import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from agentdecode import AgentDecode, current_span, observe


class Collector(BaseHTTPRequestHandler):
    bodies: list = []
    status = 202

    def do_POST(self):  # noqa: N802
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        Collector.bodies.append({"path": self.path, "auth": self.headers["Authorization"], **body})
        self.send_response(Collector.status)
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *args):
        pass


@pytest.fixture()
def server():
    Collector.bodies = []
    Collector.status = 202
    httpd = HTTPServer(("127.0.0.1", 0), Collector)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{httpd.server_port}"
    httpd.shutdown()


def spans():
    return [s for b in Collector.bodies for s in b.get("spans", [])]


def test_nesting_inputs_outputs_errors(server):
    ad = AgentDecode(api_key="adk_test", base_url=server, flush_interval=60)

    @observe(kind="tool")
    def lookup(order_id):
        return {"id": order_id, "status": "shipped"}

    @observe(kind="agent")
    def agent(question):
        lookup("42")
        with pytest.raises(RuntimeError):
            with ad.span("fails", "tool"):
                raise RuntimeError("boom")
        return "ok"

    assert agent("where?") == "ok"
    ad.shutdown()
    s = {x["name"]: x for x in spans()}
    assert s["agent"]["parent_span_id"] is None
    assert s["lookup"]["parent_span_id"] == s["agent"]["span_id"]
    assert s["lookup"]["trace_id"] == s["agent"]["trace_id"]
    assert s["lookup"]["input"] == "42"
    assert s["lookup"]["output"] == {"id": "42", "status": "shipped"}
    assert s["agent"]["input"] == "where?"
    assert s["fails"]["status"] == "error"
    assert "boom" in s["fails"]["status_message"]
    assert Collector.bodies[0]["auth"] == "Bearer adk_test"


def test_async_runs_are_separate_traces(server):
    ad = AgentDecode(api_key="adk_test", base_url=server, flush_interval=60)

    @ad.observe(kind="agent")
    async def run(n):
        await asyncio.sleep(0.01 * n)
        with ad.span("step") as span:
            span.set_output(n)
        return n

    async def main():
        return await asyncio.gather(run(1), run(2), run(3))

    assert asyncio.run(main()) == [1, 2, 3]
    ad.shutdown()
    roots = [s for s in spans() if s["name"] == "run"]
    assert len({r["trace_id"] for r in roots}) == 3
    for step in (s for s in spans() if s["name"] == "step"):
        assert any(r["span_id"] == step["parent_span_id"] and r["trace_id"] == step["trace_id"] for r in roots)


def test_trace_metadata_and_usage(server):
    ad = AgentDecode(api_key="adk_test", base_url=server, flush_interval=60)
    with ad.trace("checkout", trace_id="req-1", user_id="u1", tags=["beta"]):
        with ad.span("llm", "llm", model="gpt-4o") as s:
            s.set_usage(input_tokens=10, output_tokens=2).set_output("hi")
            assert current_span() is s
        ad.update_trace(output="done")
    ad.shutdown()
    traces = [t for b in Collector.bodies for t in b.get("traces", [])]
    assert traces[0]["trace_id"] == "req-1" and traces[0]["user_id"] == "u1" and traces[0]["output"] == "done"
    llm = next(s for s in spans() if s["name"] == "llm")
    assert llm["usage"] == {"input_tokens": 10, "output_tokens": 2}
    assert llm["trace_id"] == "req-1"


def test_wrap_openai(server):
    ad = AgentDecode(api_key="adk_test", base_url=server, flush_interval=60)

    class Completions:
        def create(self, **kw):
            return {"model": "gpt-4o-mini-2024", "choices": [{"message": {"role": "assistant", "content": "Hello"}, "finish_reason": "length"}],
                    "usage": {"prompt_tokens": 5, "completion_tokens": 1}}

    class Chat:
        completions = Completions()

    class Client:
        chat = Chat()

    client = ad.wrap_openai(Client())
    client.chat.completions.create(model="gpt-4o-mini", messages=[{"role": "user", "content": "hi"}])
    ad.shutdown()
    [s] = spans()
    assert s["kind"] == "llm" and s["model"] == "gpt-4o-mini-2024"
    assert s["output"] == {"role": "assistant", "content": "Hello"}
    assert s["attributes"]["finish_reason"] == "length"
    assert s["usage"] == {"input_tokens": 5, "output_tokens": 1}


def test_disabled_is_a_noop(server):
    ad = AgentDecode(api_key="", base_url=server)

    @ad.observe()
    def f(x):
        with ad.span("inner") as s:
            s.set_output("x").set_usage(1, 2)
        return x * 2

    assert f(2) == 4
    ad.flush()
    assert Collector.bodies == []


def test_rejected_batch_is_not_retried(server):
    Collector.status = 401
    ad = AgentDecode(api_key="adk_bad", base_url=server, flush_interval=60)
    with ad.span("a"):
        pass
    ad.shutdown()
    assert len(Collector.bodies) == 1


def test_release_is_sent_with_every_batch(server):
    from agentdecode import detect_release

    ad = AgentDecode(api_key="adk_test", base_url=server, flush_interval=60, release="1.4.0")
    with ad.trace("run"):
        pass
    ad.flush()
    assert Collector.bodies[0]["release"] == "1.4.0"

    assert detect_release({"AGENTDECODE_RELEASE": " v2 "}) == "v2"
    assert detect_release({"RENDER_GIT_COMMIT": "0123456789abcdef0123"}) == "0123456789ab"
    assert detect_release({}) is None
