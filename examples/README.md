# Examples

Small, real agents that send their runs to AgentDecode. Each one can be made to fail on purpose, so you can see what AgentDecode catches before you connect your own agent.

## Support agent (Python)

[`python/support_agent.py`](python/support_agent.py) is a tool-calling support agent for an outdoor gear shop. It runs against any OpenAI-compatible model: OpenAI, Groq, OpenRouter, or a local model through Ollama.

```sh
cd examples/python
pip install -e ../../sdks/python -r requirements.txt

export AGENTDECODE_API_KEY=adk_...                 # from your project's overview page
export AGENTDECODE_BASE_URL=http://localhost:3000  # your AgentDecode server
export OPENAI_API_KEY=sk-...                       # or, for Ollama:
# export OPENAI_BASE_URL=http://localhost:11434/v1 OPENAI_API_KEY=ollama MODEL=llama3.1

python support_agent.py                  # a normal run
python support_agent.py --break loop     # the cancel tool returns an unhelpful error; the agent retries it
python support_agent.py --break cutoff   # max_tokens is too small, so the answer is cut off
python support_agent.py --break error    # the order lookup throws; the agent swallows it and answers anyway
```

What AgentDecode should show for each:

| Command | Run outcome | Issue found |
| --- | --- | --- |
| *(none)* | Completed | None |
| `--break loop` | Flagged | Loop: `cancel_order` called with the same input 3 or more times. False success: every cancel failed, yet the agent says "Done. Your order has been cancelled." |
| `--break cutoff` | Flagged | Cut off: the model stopped at its token limit |
| `--break error` | Failed | Error: `orders-db timed out…` on the `lookup_order` step |

With a real model the exact path varies from run to run; a model may give up on the loop early, for example.

### Compare releases

Set `AGENTDECODE_RELEASE` to pretend you deployed a new version, then open the **Releases** page:

```sh
for i in $(seq 25); do AGENTDECODE_RELEASE=1.0 python support_agent.py --offline; done
for i in $(seq 25); do AGENTDECODE_RELEASE=1.1 python support_agent.py --offline --break loop; done
```

### No LLM key?

Add `--offline`. The model's replies are then scripted instead of generated, and the run is recorded with the model name `scripted` so it can't be mistaken for a real one. Everything else is real: the tools run, the SDK records each step, and the run goes to your server like any other.

```sh
python support_agent.py --offline --break loop
```
