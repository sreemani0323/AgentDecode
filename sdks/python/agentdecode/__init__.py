"""AgentDecode SDK for Python.

Records each step of an agent run (LLM calls, tool calls, retrieval, sub-agents) as a span,
nests them with contextvars (works with threads and asyncio), and ships them from a background
thread. Never raises into your code: if AgentDecode is unreachable, spans are dropped and logged.

    from agentdecode import AgentDecode, observe

    ad = AgentDecode()                      # reads AGENTDECODE_API_KEY / AGENTDECODE_BASE_URL / AGENTDECODE_RELEASE

    @observe(kind="tool")
    def lookup(order_id): ...

    @observe(kind="agent")
    def agent(question): ...
"""

from __future__ import annotations

import atexit
import contextvars
import functools
import inspect
import json
import logging
import os
import queue
import secrets
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Iterator, List, Optional, TypeVar

__all__ = ["AgentDecode", "Span", "observe", "get_client", "current_span", "detect_release"]
__version__ = "0.2.0"

log = logging.getLogger("agentdecode")
F = TypeVar("F", bound=Callable[..., Any])

_current: contextvars.ContextVar[Optional["Span"]] = contextvars.ContextVar("agentdecode_span", default=None)
_default_client: Optional["AgentDecode"] = None

KINDS = {"agent", "llm", "tool", "retrieval", "chain", "other"}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _to_json(value: Any, _depth: int = 0) -> Any:
    """Best-effort conversion to JSON-safe data (pydantic models, dataclasses, objects)."""
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if _depth > 12:
        return repr(value)
    if isinstance(value, dict):
        return {str(k): _to_json(v, _depth + 1) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_to_json(v, _depth + 1) for v in value]
    for attr in ("model_dump", "dict", "to_dict"):
        fn = getattr(value, attr, None)
        if callable(fn):
            try:
                return _to_json(fn(), _depth + 1)
            except Exception:
                pass
    if hasattr(value, "__dataclass_fields__"):
        return {k: _to_json(getattr(value, k), _depth + 1) for k in value.__dataclass_fields__}
    if isinstance(value, bytes):
        return f"<{len(value)} bytes>"
    return repr(value)


def _reset(token: "contextvars.Token[Optional[Span]]") -> None:
    try:
        _current.reset(token)
    except ValueError:  # exited in a different context (e.g. a generator resumed elsewhere)
        pass


def _error_message(err: BaseException) -> str:
    return f"{type(err).__name__}: {err}"


class Span:
    """A span in progress. Use inside ``with ad.span(...) as span`` or get it via ``current_span()``."""

    def __init__(self, client: "AgentDecode", name: str, kind: str, parent: Optional["Span"], trace_id: Optional[str] = None,
                 input: Any = None, model: Optional[str] = None, attributes: Optional[Dict[str, Any]] = None) -> None:
        self._client = client
        self.name = name
        self.kind = kind if kind in KINDS else "chain"
        self.trace_id = parent.trace_id if parent else (trace_id or secrets.token_hex(16))
        self.span_id = secrets.token_hex(8)
        self.parent_span_id = parent.span_id if parent else None
        self._start = _now()
        self._data: Dict[str, Any] = {"attributes": dict(attributes or {})}
        self._output_set = False
        self._ended = False
        if input is not None:
            self._data["input"] = input
        if model:
            self._data["model"] = model

    def set_input(self, value: Any) -> "Span":
        self._data["input"] = value
        return self

    def set_output(self, value: Any) -> "Span":
        self._data["output"] = value
        self._output_set = True
        return self

    def set_model(self, model: str, provider: Optional[str] = None) -> "Span":
        self._data["model"] = model
        if provider:
            self._data["provider"] = provider
        return self

    def set_usage(self, input_tokens: Optional[int] = None, output_tokens: Optional[int] = None) -> "Span":
        self._data["usage"] = {"input_tokens": input_tokens, "output_tokens": output_tokens}
        return self

    def set_cost(self, usd: float) -> "Span":
        self._data["cost_usd"] = usd
        return self

    def set_attributes(self, **attrs: Any) -> "Span":
        self._data["attributes"].update(attrs)
        return self

    def set_error(self, err: BaseException | str) -> "Span":
        self._data["status"] = "error"
        self._data["status_message"] = err if isinstance(err, str) else _error_message(err)
        return self

    def end(self) -> None:
        if self._ended:
            return
        self._ended = True
        content = self._client.capture_content
        d = self._data
        self._client._enqueue({
            "trace_id": self.trace_id,
            "span_id": self.span_id,
            "parent_span_id": self.parent_span_id,
            "name": self.name,
            "kind": self.kind,
            "status": d.get("status", "ok"),
            "status_message": d.get("status_message"),
            "start_time": self._start,
            "end_time": _now(),
            "model": d.get("model"),
            "provider": d.get("provider"),
            "input": _to_json(d.get("input")) if content else None,
            "output": _to_json(d.get("output")) if content else None,
            "usage": d.get("usage"),
            "cost_usd": d.get("cost_usd"),
            "attributes": _to_json(d["attributes"]),
        })


class _NoopSpan(Span):
    def __init__(self) -> None:  # noqa: D401 - intentionally minimal
        self.trace_id = ""
        self.span_id = ""
        self.parent_span_id = None
        self.name = ""
        self.kind = "chain"

    def __getattribute__(self, item: str) -> Any:
        if item.startswith("set_"):
            return lambda *a, **k: self
        if item == "end":
            return lambda: None
        return object.__getattribute__(self, item)


_NOOP = _NoopSpan()


_RELEASE_ENV = ("VERCEL_GIT_COMMIT_SHA", "RENDER_GIT_COMMIT", "RAILWAY_GIT_COMMIT_SHA", "HEROKU_SLUG_COMMIT", "SOURCE_VERSION", "GITHUB_SHA")


def detect_release(env: Any) -> Optional[str]:
    """AGENTDECODE_RELEASE, else the deploy's git commit (first 12 characters) from common hosts."""
    explicit = (env.get("AGENTDECODE_RELEASE") or "").strip()
    if explicit:
        return explicit[:128]
    for k in _RELEASE_ENV:
        v = (env.get(k) or "").strip()
        if v:
            return v[:12]
    return None


class AgentDecode:
    """Client. Create one per process; the most recent one is used by the module-level ``observe``."""

    def __init__(self, api_key: Optional[str] = None, base_url: Optional[str] = None, *, enabled: bool = True,
                 capture_content: bool = True, flush_at: int = 100, flush_interval: float = 1.0,
                 max_queue_size: int = 10_000, timeout: float = 10.0, release: Optional[str] = None) -> None:
        global _default_client
        self.api_key = api_key or os.environ.get("AGENTDECODE_API_KEY", "")
        self.base_url = (base_url or os.environ.get("AGENTDECODE_BASE_URL") or "https://agent-decode.vercel.app").rstrip("/")
        # Your app's version or deploy id, so AgentDecode can compare releases.
        self.release = release or detect_release(os.environ)
        self.enabled = enabled and bool(self.api_key) and os.environ.get("AGENTDECODE_DISABLED", "") not in ("1", "true")
        self.capture_content = capture_content
        self.flush_at = max(1, flush_at)
        self.flush_interval = flush_interval
        self.timeout = timeout
        self._queue: "queue.Queue[Dict[str, Any]]" = queue.Queue(maxsize=max_queue_size)
        self._traces: Dict[str, Dict[str, Any]] = {}
        self._lock = threading.Lock()
        self._send_lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._dropped = 0
        _default_client = self
        if self.enabled:
            self._thread = threading.Thread(target=self._run, name="agentdecode-flush", daemon=True)
            self._thread.start()
            atexit.register(self.shutdown)
        elif enabled and not self.api_key:
            log.warning("agentdecode: no API key (set AGENTDECODE_API_KEY); tracing is off.")

    # ---- instrumentation -------------------------------------------------------------------

    @contextmanager
    def span(self, name: str, kind: str = "chain", *, input: Any = None, model: Optional[str] = None,
             **attributes: Any) -> Iterator[Span]:
        """Record a block of code as a span. Nested spans become children."""
        if not self.enabled:
            yield _NOOP
            return
        span = Span(self, name, kind, _current.get(), input=input, model=model, attributes=attributes)
        token = _current.set(span)
        try:
            yield span
        except BaseException as err:
            span.set_error(err)
            raise
        finally:
            _reset(token)
            span.end()

    @contextmanager
    def trace(self, name: str, *, trace_id: Optional[str] = None, user_id: Optional[str] = None,
              session_id: Optional[str] = None, tags: Optional[List[str]] = None,
              metadata: Optional[Dict[str, Any]] = None, input: Any = None) -> Iterator[Span]:
        """Start a new run explicitly (root span), with user/session ids and tags."""
        if not self.enabled:
            yield _NOOP
            return
        span = Span(self, name, "agent", None, trace_id=trace_id, input=input)
        self.update_trace(trace_id=span.trace_id, name=name, user_id=user_id, session_id=session_id, tags=tags, metadata=metadata)
        token = _current.set(span)
        try:
            yield span
        except BaseException as err:
            span.set_error(err)
            raise
        finally:
            _reset(token)
            span.end()

    def observe(self, name: Optional[str] = None, kind: str = "chain", *, capture_input: bool = True,
                capture_output: bool = True) -> Callable[[F], F]:
        """Decorator: record each call of a function (sync, async, generator) as a span."""
        return _make_observe(lambda: self, name, kind, capture_input, capture_output)

    def update_trace(self, *, trace_id: Optional[str] = None, name: Optional[str] = None, user_id: Optional[str] = None,
                     session_id: Optional[str] = None, tags: Optional[List[str]] = None,
                     metadata: Optional[Dict[str, Any]] = None, input: Any = None, output: Any = None) -> None:
        """Set run-level fields on the current (or given) trace."""
        if not self.enabled:
            return
        cur = _current.get()
        tid = trace_id or (cur.trace_id if cur else None)
        if not tid:
            return
        fields = {"name": name, "user_id": user_id, "session_id": session_id, "tags": tags, "metadata": _to_json(metadata)}
        if self.capture_content:
            fields.update(input=_to_json(input), output=_to_json(output))
        with self._lock:
            t = self._traces.setdefault(tid, {"trace_id": tid})
            t.update({k: v for k, v in fields.items() if v is not None})

    def score(self, trace_id: str, name: str, value: float, comment: Optional[str] = None,
              span_id: Optional[str] = None) -> None:
        """Attach a score (user feedback, test result, metric) to a run. Flushes first."""
        if not self.enabled:
            return
        self.flush()
        body = {"trace_id": trace_id, "name": name, "value": value}
        if comment:
            body["comment"] = comment
        if span_id:
            body["span_id"] = span_id
        try:
            self._post("/api/v1/scores", body)
        except Exception as err:  # pragma: no cover - network
            log.warning("agentdecode: could not send score: %s", err)

    def wrap_openai(self, client: Any) -> Any:
        """Instrument an OpenAI (or compatible) client in place. Returns the same client."""
        completions = getattr(getattr(client, "chat", None), "completions", None)
        if completions is not None and not getattr(completions.create, "_agentdecode", False):
            completions.create = self._wrap_llm(completions.create, "openai.chat", "openai", _openai_result)
        responses = getattr(client, "responses", None)
        if responses is not None and hasattr(responses, "create") and not getattr(responses.create, "_agentdecode", False):
            responses.create = self._wrap_llm(responses.create, "openai.responses", "openai", _openai_result)
        return client

    def wrap_anthropic(self, client: Any) -> Any:
        """Instrument an Anthropic client in place. Returns the same client."""
        messages = getattr(client, "messages", None)
        if messages is not None and not getattr(messages.create, "_agentdecode", False):
            messages.create = self._wrap_llm(messages.create, "anthropic.messages", "anthropic", _anthropic_result)
        return client

    def _wrap_llm(self, fn: Callable[..., Any], name: str, provider: str, on_result: Callable[[Span, Any], None]) -> Callable[..., Any]:
        keep = ("temperature", "max_tokens", "max_completion_tokens", "top_p", "tool_choice", "tools")

        def start(kwargs: Dict[str, Any]):
            messages = kwargs.get("messages", kwargs.get("input"))
            if kwargs.get("system") is not None and isinstance(messages, list):
                messages = [{"role": "system", "content": kwargs["system"]}, *messages]
            cm = self.span(name, "llm", input=messages, model=kwargs.get("model"),
                           **{k: kwargs[k] for k in keep if k in kwargs})
            span = cm.__enter__()
            span.set_model(kwargs.get("model") or "", provider)
            return cm, span

        def finish(cm, span, kwargs, result):
            if kwargs.get("stream"):
                span.set_attributes(stream=True)
            else:
                try:
                    on_result(span, result)
                except Exception:  # never break the caller over telemetry
                    log.debug("agentdecode: could not read LLM result", exc_info=True)
            cm.__exit__(None, None, None)

        if inspect.iscoroutinefunction(fn):
            @functools.wraps(fn)
            async def awrapper(*args: Any, **kwargs: Any) -> Any:
                cm, span = start(kwargs)
                try:
                    result = await fn(*args, **kwargs)
                except BaseException as err:
                    cm.__exit__(type(err), err, err.__traceback__)
                    raise
                finish(cm, span, kwargs, result)
                return result
            awrapper._agentdecode = True  # type: ignore[attr-defined]
            return awrapper

        @functools.wraps(fn)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            cm, span = start(kwargs)
            try:
                result = fn(*args, **kwargs)
            except BaseException as err:
                cm.__exit__(type(err), err, err.__traceback__)
                raise
            finish(cm, span, kwargs, result)
            return result
        wrapper._agentdecode = True  # type: ignore[attr-defined]
        return wrapper

    # ---- delivery --------------------------------------------------------------------------

    def flush(self) -> None:
        """Send everything queued now (blocks). Call before a short-lived script or function exits."""
        if not self.enabled:
            return
        with self._send_lock:
            while True:
                spans: List[Dict[str, Any]] = []
                while len(spans) < 500:
                    try:
                        spans.append(self._queue.get_nowait())
                    except queue.Empty:
                        break
                with self._lock:
                    traces = list(self._traces.values())
                    self._traces.clear()
                if not spans and not traces:
                    return
                batch: Dict[str, Any] = {"spans": spans, "traces": traces}
                if self.release:
                    batch["release"] = self.release
                self._send(batch)

    def shutdown(self) -> None:
        """Flush and stop the background thread."""
        if not self.enabled or self._stop.is_set():
            return
        self._stop.set()
        self._wake.set()
        self.flush()

    def _enqueue(self, span: Dict[str, Any]) -> None:
        try:
            self._queue.put_nowait(span)
        except queue.Full:
            if self._dropped % 1000 == 0:
                log.warning("agentdecode: queue full; dropping spans")
            self._dropped += 1
            return
        if self._queue.qsize() >= self.flush_at:
            self._wake.set()

    def _run(self) -> None:
        while not self._stop.is_set():
            self._wake.wait(self.flush_interval)
            self._wake.clear()
            try:
                self.flush()
            except Exception:  # pragma: no cover
                log.exception("agentdecode: flush failed")

    def _post(self, path: str, body: Dict[str, Any]) -> None:
        req = urllib.request.Request(
            self.base_url + path,
            data=json.dumps(body, default=repr).encode(),
            method="POST",
            headers={"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json",
                     "User-Agent": f"agentdecode-python/{__version__}"},
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as res:  # noqa: S310 - URL is configured by the user
            res.read()

    def _send(self, batch: Dict[str, Any]) -> None:  # noqa: C901
        for attempt in range(4):
            try:
                self._post("/api/v1/traces", batch)
                return
            except urllib.error.HTTPError as err:
                if err.code < 500 and err.code not in (408, 429):
                    detail = err.read()[:300].decode(errors="replace")
                    log.warning("agentdecode: traces rejected (HTTP %s): %s", err.code, detail)
                    return
                retry_after = err.headers.get("Retry-After") if err.headers else None
                delay = float(retry_after) if retry_after and retry_after.isdigit() else 0.25 * 2 ** attempt
                if delay > _MAX_RETRY_WAIT_SEC:
                    # The project's daily run limit is used up: drop rather than block until midnight UTC.
                    detail = err.read()[:300].decode(errors="replace")
                    log.warning("agentdecode: traces dropped (HTTP %s): %s", err.code, detail)
                    return
            except Exception as err:
                if attempt == 3:
                    log.warning("agentdecode: could not send traces: %s", err)
                    return
                delay = 0.25 * 2 ** attempt
            time.sleep(delay)
        log.warning("agentdecode: gave up sending %d spans", len(batch["spans"]))


_MAX_RETRY_WAIT_SEC = 30  # longer Retry-After means the daily run limit is reached


def _openai_result(span: Span, res: Any) -> None:
    data = _to_json(res)
    if not isinstance(data, dict):
        return
    if data.get("model"):
        span.set_model(data["model"], "openai")
    choices = data.get("choices")
    if choices:
        span.set_output(choices[0].get("message"))
        if choices[0].get("finish_reason"):
            span.set_attributes(finish_reason=choices[0]["finish_reason"])
    elif "output" in data:
        span.set_output(data.get("output_text") or data["output"])
        if (data.get("incomplete_details") or {}).get("reason") == "max_output_tokens":
            span.set_attributes(finish_reason="length")
    u = data.get("usage") or {}
    if u:
        span.set_usage(u.get("prompt_tokens", u.get("input_tokens")), u.get("completion_tokens", u.get("output_tokens")))


def _anthropic_result(span: Span, res: Any) -> None:
    data = _to_json(res)
    if not isinstance(data, dict):
        return
    if data.get("model"):
        span.set_model(data["model"], "anthropic")
    span.set_output({"role": "assistant", "content": data.get("content")})
    if data.get("stop_reason"):
        span.set_attributes(finish_reason=data["stop_reason"])
    u = data.get("usage") or {}
    if u:
        span.set_usage(u.get("input_tokens"), u.get("output_tokens"))


def _bind_input(fn: Callable[..., Any], args: tuple, kwargs: dict) -> Any:
    try:
        bound = inspect.signature(fn).bind_partial(*args, **kwargs)
        data = {k: v for k, v in bound.arguments.items() if k not in ("self", "cls")}
    except (TypeError, ValueError):
        data = {"args": list(args), "kwargs": kwargs}
    return next(iter(data.values())) if len(data) == 1 else data


def _make_observe(get: Callable[[], Optional[AgentDecode]], name: Optional[str], kind: str,
                  capture_input: bool, capture_output: bool) -> Callable[[F], F]:
    def decorator(fn: F) -> F:
        span_name = name or fn.__name__

        def open_span(args: tuple, kwargs: dict):
            client = get()
            if client is None or not client.enabled:
                return None, _NOOP
            cm = client.span(span_name, kind, input=_bind_input(fn, args, kwargs) if capture_input else None)
            return cm, cm.__enter__()

        def close(cm, err: Optional[BaseException] = None) -> None:
            if cm is None:
                return
            if err is None:
                cm.__exit__(None, None, None)
            else:
                cm.__exit__(type(err), err, err.__traceback__)

        if inspect.iscoroutinefunction(fn):
            @functools.wraps(fn)
            async def awrapper(*args: Any, **kwargs: Any) -> Any:
                cm, span = open_span(args, kwargs)
                try:
                    result = await fn(*args, **kwargs)
                except BaseException as err:
                    close(cm, err)
                    raise
                if capture_output and not getattr(span, "_output_set", True):
                    span.set_output(result)
                close(cm)
                return result
            return awrapper  # type: ignore[return-value]

        if inspect.isgeneratorfunction(fn):
            @functools.wraps(fn)
            def gwrapper(*args: Any, **kwargs: Any) -> Any:
                cm, span = open_span(args, kwargs)
                items: List[Any] = []
                try:
                    for item in fn(*args, **kwargs):
                        if capture_output and len(items) < 1000:
                            items.append(item)
                        yield item
                except BaseException as err:
                    close(cm, err)
                    raise
                if capture_output and not getattr(span, "_output_set", True):
                    span.set_output("".join(items) if items and all(isinstance(i, str) for i in items) else items)
                close(cm)
            return gwrapper  # type: ignore[return-value]

        @functools.wraps(fn)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            cm, span = open_span(args, kwargs)
            try:
                result = fn(*args, **kwargs)
            except BaseException as err:
                close(cm, err)
                raise
            if capture_output and not getattr(span, "_output_set", True):
                span.set_output(result)
            close(cm)
            return result
        return wrapper  # type: ignore[return-value]

    return decorator


def observe(name: Optional[str] = None, kind: str = "chain", *, capture_input: bool = True,
            capture_output: bool = True) -> Callable[[F], F]:
    """Decorator using the most recently created ``AgentDecode`` client (created lazily from env vars)."""
    return _make_observe(get_client, name, kind, capture_input, capture_output)


def get_client() -> AgentDecode:
    """The default client, created from environment variables on first use."""
    global _default_client
    if _default_client is None:
        _default_client = AgentDecode()
    return _default_client


def current_span() -> Optional[Span]:
    """The span the current code is running in, if any."""
    return _current.get()

