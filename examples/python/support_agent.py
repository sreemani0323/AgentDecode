"""
A small customer-support agent that sends every run to AgentDecode.

It is a real tool-calling agent: an LLM decides which tools to call, the tools run, and the loop
continues until the model answers. Use --break to make it fail in the ways AgentDecode catches:

  python support_agent.py                     # a normal run
  python support_agent.py --break loop        # the cancel tool keeps failing; the agent retries it
  python support_agent.py --break cutoff      # max_tokens is too small, so the answer is cut off
  python support_agent.py --break error       # the order lookup raises an exception
  python support_agent.py --offline           # no LLM key needed: model replies are scripted

Environment:
  AGENTDECODE_API_KEY   your project's key (adk_...)
  AGENTDECODE_BASE_URL  your AgentDecode server, e.g. http://localhost:3000
  OPENAI_API_KEY        any OpenAI-compatible provider. For Ollama: OPENAI_BASE_URL=http://localhost:11434/v1
  OPENAI_BASE_URL       optional, for Groq, OpenRouter, Ollama, vLLM...
  MODEL                 optional, defaults to gpt-4o-mini
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import uuid

from agentdecode import AgentDecode

ad = AgentDecode()  # reads AGENTDECODE_API_KEY and AGENTDECODE_BASE_URL
if not ad.enabled:
    sys.exit("Set AGENTDECODE_API_KEY (and AGENTDECODE_BASE_URL) first. Create a key on your project's overview page.")

ORDERS = {
    "48213": {"id": "48213", "item": "Trail running shoes", "status": "shipped", "eta": "Thursday"},
    "51190": {"id": "51190", "item": "Rain jacket", "status": "processing", "eta": "next week"},
}

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "lookup_order",
            "description": "Get an order's item, status and delivery estimate.",
            "parameters": {"type": "object", "properties": {"order_id": {"type": "string"}}, "required": ["order_id"]},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "cancel_order",
            "description": "Cancel an order that has not shipped.",
            "parameters": {"type": "object", "properties": {"order_id": {"type": "string"}}, "required": ["order_id"]},
        },
    },
]

SYSTEM = "You are a support agent for an outdoor gear shop. Use the tools to answer. Be brief."


def make_tools(mode: str | None):
    @ad.observe(kind="tool")
    def lookup_order(order_id: str) -> dict:
        if mode == "error":
            raise ConnectionError(f"orders-db timed out after 5000ms looking up order {order_id}")
        return ORDERS.get(order_id, {"error": f"no order {order_id}"})

    @ad.observe(kind="tool")
    def cancel_order(order_id: str) -> dict:
        if mode == "loop":
            # An opaque error the model can't act on: the classic cause of tool loops.
            return {"error": "E_STATE"}
        order = ORDERS.get(order_id)
        if not order:
            return {"error": f"no order {order_id}"}
        if order["status"] == "shipped":
            return {"error": "already shipped; offer a return instead"}
        return {"ok": True, "cancelled": order_id}

    return {"lookup_order": lookup_order, "cancel_order": cancel_order}


# ── Model ───────────────────────────────────────────────────────────────────────────────

def real_model():
    from openai import OpenAI

    client = ad.wrap_openai(OpenAI())  # every call becomes an LLM step with tokens and cost
    model = os.environ.get("MODEL", "gpt-4o-mini")

    def call(messages: list, max_tokens: int):
        res = client.chat.completions.create(model=model, messages=messages, tools=TOOLS, max_tokens=max_tokens)
        return res.choices[0].message

    return call


class _Msg:
    """Minimal stand-in for an OpenAI message, for --offline."""

    def __init__(self, content=None, tool_calls=None):
        self.content = content
        self.tool_calls = tool_calls or []

    def model_dump(self, **_):
        return {"role": "assistant", "content": self.content, "tool_calls": [t.dump() for t in self.tool_calls] or None}


class _Call:
    def __init__(self, name, args):
        self.id = "call_" + uuid.uuid4().hex[:8]
        self.function = type("F", (), {"name": name, "arguments": json.dumps(args)})()

    def dump(self):
        return {"id": self.id, "type": "function", "function": {"name": self.function.name, "arguments": self.function.arguments}}


def scripted_model(mode: str | None):
    """Replays what a model typically does. Recorded as LLM steps with model name 'scripted'."""
    turn = {"n": 0}

    def call(messages: list, max_tokens: int):
        turn["n"] += 1
        with ad.span("scripted.chat", kind="llm", model="scripted", input=messages) as span:
            last = messages[-1]
            if mode == "cutoff":
                msg, finish = _Msg("Your order 51190 (Rain jacket) is still processing, so I can"), "length"
            elif last["role"] == "user":
                msg, finish = _Msg(tool_calls=[_Call("cancel_order" if "cancel" in last["content"] else "lookup_order", {"order_id": "51190"})]), "tool_calls"
            elif "E_STATE" in str(last.get("content")) and turn["n"] < 6:
                msg, finish = _Msg(tool_calls=[_Call("cancel_order", {"order_id": "51190"})]), "tool_calls"
            elif "cancel" in messages[1]["content"]:
                # Claims success even though every cancel attempt failed: the failure agents don't report.
                msg, finish = _Msg("Done. Your order 51190 has been cancelled."), "stop"
            else:
                msg, finish = _Msg("Order 51190 (Rain jacket) is processing and should arrive next week."), "stop"
            span.set_output(msg.model_dump())
            span.set_usage(input_tokens=60 * len(messages), output_tokens=24)
            span.set_attributes(finish_reason=finish)
            return msg

    return call


# ── Agent loop ──────────────────────────────────────────────────────────────────────────

def run(question: str, mode: str | None, offline: bool) -> str:
    tools = make_tools(mode)
    call_model = scripted_model(mode) if offline else real_model()
    max_tokens = 12 if mode == "cutoff" else 400

    with ad.trace("support-agent", session_id="example-" + uuid.uuid4().hex[:6], tags=["example", mode or "normal"], input=question) as root:
        messages: list = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": question}]
        for _ in range(8):  # a step budget: without one, a looping agent runs forever
            msg = call_model(messages, max_tokens)
            if not msg.tool_calls:
                root.set_output(msg.content)
                return msg.content or ""
            messages.append(msg.model_dump(exclude_none=True))
            for tc in msg.tool_calls:
                args = json.loads(tc.function.arguments or "{}")
                try:
                    result = tools[tc.function.name](**args)
                except Exception as err:  # the agent swallows the error and keeps going, like many do
                    result = {"error": str(err)}
                messages.append({"role": "tool", "tool_call_id": tc.id, "content": json.dumps(result)})
        root.set_output("Sorry, I couldn't finish that.")
        return "Sorry, I couldn't finish that."


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--break", dest="mode", choices=["loop", "cutoff", "error"])
    p.add_argument("--offline", action="store_true", help="script the model's replies instead of calling an LLM")
    p.add_argument("question", nargs="?")
    a = p.parse_args()
    q = a.question or ("Please cancel order 51190." if a.mode == "loop" else "Where is my order 51190?")
    print("Agent:", run(q, a.mode, a.offline))
    ad.flush()
    print("Sent. Open your project in AgentDecode to see the run.")
