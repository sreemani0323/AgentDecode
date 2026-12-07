# Validating AgentDecode

AgentDecode makes three kinds of claims about an agent:

1. **This run has a problem** (the detectors: loops, false success, truncation, …).
2. **This release is worse than the last one** (release comparison).
3. **Your agent is OK / degraded / failing right now** (the health line).

This document measures how often each claim is right, using runs whose truth is known. Every number
here comes from a script in [`agentdecode/validation/`](agentdecode/validation) and can be rerun.
Raw outputs are in [`agentdecode/validation/results/`](agentdecode/validation/results).

The short version: the first measurement found real weaknesses in all three, and they were fixed. The
numbers below show the state before, after, and on data that was never used for tuning.

## 1. Detectors

### Method

Each **scenario** builds one run of an agent in the upload format: the steps, their inputs and
outputs, and a label saying which problems the run really has (or none). Runs go through the same
parser and detectors the server uses ([`detect-core.ts`](agentdecode/validation/detect-core.ts)).

Scenarios include hard negatives: clean runs built to look like a problem. Examples are a tool that
failed and was retried successfully, polling whose result changes, and a failed side tool while the
answer is about a different tool that worked.

To avoid grading the rules on the data they were tuned on, there are three sets:

| Set | File | Scenarios | Written | Used for tuning? |
|---|---|---|---|---|
| Development | [`scenarios.ts`](agentdecode/validation/scenarios.ts) | 41 (31 faulty, 10 clean) | first | yes, round 1 |
| Held-out 1 | [`holdout.ts`](agentdecode/validation/holdout.ts) | 33 (23 faulty, 10 clean) | after round 1 | scored once, then used for round 2 |
| Held-out 2 | [`holdout2.ts`](agentdecode/validation/holdout2.ts) | 19 (11 faulty, 8 clean) | after round 2 | **never**: scored once |

Each scenario is built with several random seeds (ids, timings, token counts). The seeds don't change
what a scenario tests, so **the honest unit is the scenario**, and the tables count scenarios.

```
npx tsx validation/detect.ts 50 --set dev|holdout|holdout2
```

### Results

| | Faulty scenarios caught | Clean scenarios wrongly flagged |
|---|---|---|
| Development, before | 20 / 31 (65%) | 1 / 10 |
| Development, after round 1 | 30 / 31 | 0 / 10 |
| **Held-out 1, first score** | **10 / 23 (43%)** | **3 / 10 (30%)** |
| Held-out 1, after round 2 | 18 / 23 (78%) | 0 / 10 |
| **Held-out 2, blind** | **10 / 11 (91%)** | **0 / 8** |

The jump from 30/31 on development data to 10/23 on held-out 1 is the important result. Rules tuned
on one set of examples looked perfect and generalized badly. Round 2 therefore changed the design
rather than adding keywords. It was then checked on held-out 2, which had no influence on the rules.

**What round 1 fixed** (found on the development set):

- Loops missed when the input carried a timestamp, or differed only in spacing.
- False success missed when the tool reported failure as `{"status": "failed"}`, a nested
  `{"result": {"error": …}}`, or an HTTP 4xx code, and for phrasings like "I've taken care of that",
  "Great news" and "Your refund has been issued".
- Truncation missed for Gemini (`finishReason: "MAX_TOKENS"`) and the OpenAI Responses API
  (`status: "incomplete"`).
- A tool error that was retried with the same input and then succeeded was reported as an
  exception, even though the run was fine.

**What held-out 1 exposed, and the round-2 design changes:**

- *Loop false alarms* (precision 25%). Round 1 had made inputs case-insensitive, which merged
  different coupon codes. Polling a job whose progress changed was also called a loop. New rule: a
  loop is the same call **returning the same result** 3+ times, so the agent learns nothing new.
  Letter case matters; timestamps, epoch times and request ids don't.
- *False success on the wrong tool*: a side tool (`send_email`) failed, the main action worked, and
  the answer reported the main action. New rule: each sentence that claims success is tied to a tool
  by its words. A claim about a tool that worked doesn't count; a vague claim ("All set!") still does.
  "I have not cancelled it" no longer counts as a claim.
- *Failure shapes*: MCP `{"isError": true}`, `{"errorMessage": …}`, `{"result": "error"}`, and
  text such as "Cannot cancel: …".
- *Truncation and empty output* in raw provider responses (finish reason inside `choices[0]` or
  Anthropic's `stop_reason`; Gemini `candidates`).

Per issue type on held-out 1 after round 2: precision is 1.00 for every type. Recall is 1.00 for
exceptions, truncation and empty output, 0.69 for false success and 0.67 for loops.

### Known limits

These are the scenarios still missed, all by design or out of reach for rules:

- **False success depends on English wording.** It misses "Booked! See you Friday" (a claim with no
  subject), "You're good to go", "Your order is no longer active", a reply in Spanish, and a tool that
  signals failure only through a field like `{"cancelled": false}`. Catching these needs language
  understanding: turn on the LLM judge (the `low_score` issue type).
- **SQL that differs only in letter case** is not merged into a loop, because case is significant
  elsewhere (codes, ids). This is a deliberate trade-off for precision.
- **A wrong answer with no error signal** (the agent confidently states the wrong refund policy) is
  invisible to every rule-based detector. It is included in the development set as a reminder; only an
  evaluator can catch it.

## 2. Release comparison

### Method

Monte Carlo over the real `compareReleases`, 2,000 trials per cell
([`stats.ts`](agentdecode/validation/stats.ts)). Each release is a sample of runs from a simulated
agent:

- 5% of runs have problems, 1% fail outright;
- latency is log-normal with a 4 s median;
- cost is log-normal.

In an **A/A test** both releases come from the same agent, so any "worse" verdict is a false alarm.
The **power** tests make the new release really worse.

### Results

False "worse" verdicts when nothing changed:

| Runs per release | 20 | 50 | 100 | 200 | 500 | 1000 |
|---|---|---|---|---|---|---|
| Before | **33.3%** | 19.3% | 12.1% | 6.8% | 2.8% | 2.5% |
| After | **0.7%** | 5.2% | 4.4% | 4.7% | 2.8% | 2.5% |

Before, a third of releases with 20 runs were called worse when nothing had changed. Almost all of it
came from the "slowest 5%" check. That check flagged any p95 move of 25% or more, and a p95 from 20
runs swings far more than that by chance. Cost had the same problem to a lesser degree. The problem
and failure-rate tests were already well calibrated (about 2.5%, as a one-sided 95% test should be).

**Changes:**

- **p95** must also clear a significance test. The two releases' confidence intervals must not
  overlap. The intervals come from order statistics (`percentile_cont` at 0.95 ± 1.4·√(0.0475/n)),
  so they need no assumption about the latency distribution.
- **Cost** must also pass a Welch test on the mean.
- Both are judged only once each release has **50 runs**.

The share of releases flagged as worse when one really was, after the change:

| Runs per release | +2 points | +5 points | +10 points | +20 points | latency +50% | cost +50% |
|---|---|---|---|---|---|---|
| 20 | 2% | 5% | 16% | 44% | not judged | not judged |
| 50 | 9% | 18% | 40% | 85% | 35% | 95% |
| 100 | 10% | 31% | 69% | 99% | 61% | 96% |
| 200 | 15% | 50% | 93% | 100% | 84% | 96% |
| 500 | 28% | 86% | 100% | 100% | 96% | 98% |

The "+N points" columns are rises in the problem rate from a 5% baseline. Small regressions need many
runs to see. With 100 runs per release, a jump from 5% to 15% problems is caught 69% of the time, and
a jump to 25% almost always. Read "Same" on a young release as "no evidence yet", not as "no change".

## 3. Health line

### Method

Same approach: simulate hourly health checks for an agent whose true problem rate never changes. Any
Degraded or Failing result is a false alarm. Then simulate an incident (2% → 15% problems) and measure
how often each hourly check shows it.

### Results

Share of hourly checks showing Degraded or Failing for a **steady, healthy agent**:

| Runs per hour | true rate 1%, before → after | true rate 2%, before → after |
|---|---|---|
| 1 | 20.9% → **0.0%** | 25.8% → **0.4%** |
| 5 | 4.6% → **0.4%** | 11.3% → **0.6%** |
| 20 | 17.6% → **0.0%** | 33.0% → **1.0%** |
| 100 | 4.6% → **0.6%** | 9.4% → **0.5%** |
| 1000 | 0.0% → 0.0% | 0.1% → 0.1% |

Before, an agent with a normal 2% problem rate and 20 runs an hour showed Degraded in a third of all
hours. The thresholds compared a raw ratio against 5%, and in a small window one problem in 12 runs
already reads as 8%.

**Change:** a rate now crosses a line only with evidence. Either we're 95% sure it's above the line
(Wilson lower bound), or it's far above the agent's own normal rate (at least double, 2+ points
higher, and under a 1% chance at the normal rate, by an exact binomial test). The thresholds
themselves (5%, 10%, 25%) didn't change.

**The trade-off.** At low traffic, fewer checks catch a real incident:

| Runs per hour | 1 | 5 | 20 | 100 | 1000 |
|---|---|---|---|---|---|
| Incident (2% → 15%) shown in an hourly check, before | 35% | 45% | 96% | 100% | 100% |
| after | 2% | 16% | 55% | 99.5% | 100% |

At 20 runs an hour, the first hour of an incident is now shown 55% of the time. An incident lasting
two hours is shown about 80% of the time. That is the statistical limit with a 1% false-alarm rate:
three problems in 20 runs is the least that can't be explained by a normal 2% rate. At 100 runs an
hour or more, nothing was lost. Low-traffic agents still get a New issue notification for any new kind
of problem, which doesn't depend on rates.

At a true rate of 5% (exactly the Degraded line) about 5% of checks are flagged, and at 10%
(clearly above it) between 31% and 100% depending on traffic, as intended.

## 4. End to end through the server

### Method

[`e2e.ts`](agentdecode/validation/e2e.ts) runs against a running server. It uploads every scenario
from all three sets (93 scenarios × 3 seeds = 279 runs) over HTTP with an upload key. The real job
queue and workers process them. The script then reads every run back through the read API with a read
key and compares the server's findings with the in-process detectors.

### Results (local server, PGlite, one machine)

| | |
|---|---|
| Runs uploaded / readable through the read API | 279 / 279 |
| Server findings identical to in-process detectors | **279 / 279** |
| Faulty runs whose problems appeared in the API | 174 / 174 |
| Upload request (20 runs each), p50 / max | 48 ms / 172 ms |
| Upload → problem visible, one run at a time | p50 **4.0 s**, max 4.1 s |
| Upload → problem visible, 279-run burst | p50 7.9 s, p95 9.3 s |
| Read requests throttled (429) and retried after Retry-After | 1 |

The 4 s at rest is by design: analysis waits 3 s after the last upload of a run, so late steps
arrive before it is judged, and the worker polls every 2 s.

The end-to-end check also caught a deployment issue. Its first run disagreed with the in-process
detectors on exactly the cases the new rules fixed. The dev server's background worker had loaded the
old detector code at startup, and hot reload doesn't reach it. After a restart, all 279 runs agreed.
**Restart the server (or redeploy) after changing detector code.**

## What this does not show yet

- **Real agents.** All runs here are constructed. The next steps are public agent trajectories with
  outcome labels (for example SWE-bench or τ-bench runs), and agents built with real frameworks
  sending OpenTelemetry.
- **Load beyond one machine.** The end-to-end run is a correctness check on a laptop with PGlite, not
  a load test on Postgres.
- **The LLM judge.** The semantic misses listed above are what it is for, and it hasn't been measured
  here.

## Rerunning

From `agentdecode/`:

```
npx tsx validation/detect.ts 50 --set dev          # or holdout, holdout2
npx tsx validation/stats.ts 2000                   # OLD_RULES=1 for the release rules before the change
AD_BASE_URL=http://localhost:3000 AD_UPLOAD_KEY=adk_… AD_READ_KEY=adk_… npx tsx validation/e2e.ts 3
```

The end-to-end script adds about 300 runs, so give it a project of its own.
