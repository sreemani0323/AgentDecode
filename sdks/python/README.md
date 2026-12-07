# agentdecode (Python)

Trace AI agents and catch the failures they don't report: tool loops, empty and truncated answers, errors, slow calls and cost spikes. Zero dependencies, Python 3.9+.

```bash
pip install agentdecode
export AGENTDECODE_API_KEY=adk_...
export AGENTDECODE_BASE_URL=https://your-agentdecode-host   # if self-hosting
```

```python
from agentdecode import AgentDecode, observe
from openai import OpenAI

ad = AgentDecode()
client = ad.wrap_openai(OpenAI())        # or ad.wrap_anthropic(Anthropic())

@observe(kind="tool")
def lookup_order(order_id: str) -> dict: ...

@observe(kind="agent")
def support_agent(message: str) -> str:
    order = lookup_order("00048213")
    reply = client.chat.completions.create(model="gpt-4o-mini", messages=[{"role": "user", "content": message}])
    return reply.choices[0].message.content
```

- `@observe(name=None, kind="chain")` works on sync and async functions and generators. Arguments become the input and the return value the output.
- `with ad.span("rerank", "retrieval", input=docs) as span:` records a block. Use `span.set_output(...)`, `span.set_usage(input_tokens, output_tokens)`, `span.set_model(...)` and `span.set_attributes(...)`.
- `with ad.trace("checkout", user_id="u_1", session_id="s_1", tags=["beta"]):` starts a run with your own ids.
- `ad.update_trace(output=...)` sets fields on the current run, and `ad.score(trace_id, "thumbs_up", 1)` attaches feedback.
- `AgentDecode(capture_content=False)` sends timings, status and token usage only, without inputs or outputs.

Spans are sent from a background thread in batches and flushed at exit. In short-lived environments (serverless functions, notebooks), call `ad.flush()` when you're done. Tracing never raises into your code. Without an API key, or with `AGENTDECODE_DISABLED=1`, everything runs unchanged and nothing is sent.
