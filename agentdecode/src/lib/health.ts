/**
 * "Is my agent OK right now?" in one line. Pure, so the rules are unit-tested and documented
 * in one place (docs: "The health line").
 *
 *   Failing   10%+ of recent runs failed outright, or 25%+ had any problem
 *   Degraded  5%+ had a problem, a new issue appeared, or the problem rate doubled vs. the week before
 *   Healthy   otherwise
 *   Quiet     no runs in the last 24 hours (nothing to judge; maybe the agent stopped sending)
 *
 * Every rate rule needs evidence, not just a ratio, because windows are often small (1 problem in
 * 12 runs is "8%"). A rate crosses a bar when either
 *   - we are 95% sure it is above the bar (Wilson lower bound), or
 *   - it is above the bar AND far above this agent's normal rate: at least double, 2+ points
 *     higher, and a count that would happen by chance less than 1% of the time at the normal rate.
 * Judging the raw ratio showed a steady, healthy agent as Degraded in up to a third of hours
 * (validation/stats.ts, VALIDATION.md).
 *
 * "Recent" is the last hour when it has at least 5 runs, otherwise the last 24 hours, so a
 * low-traffic agent isn't judged on one or two runs.
 */

export type HealthLevel = 'healthy' | 'degraded' | 'failing' | 'quiet'

export interface HealthInput {
  window: '1h' | '24h'
  runs: number
  failed: number
  withProblems: number
  /** Share of runs with a problem (%) over the 7 days before the window; null without enough data. */
  baselineRate: number | null
  lastRunAt: Date | null
  worstTool: { name: string; calls: number; failed: number } | null
  topIssue: { id: string; title: string; runs: number } | null
  newIssues: number
}

export interface Health {
  level: HealthLevel
  title: string
  summary: string
  cause: string | null
  /** Where to click to see the cause. */
  link: { kind: 'tool'; name: string } | { kind: 'issue'; id: string } | null
}

const pct = (n: number) => `${n < 10 && n % 1 ? n.toFixed(1) : Math.round(n)}%`
export const WINDOW_LABEL = { '1h': 'the last hour', '24h': 'the last 24 hours' } as const

export function assessHealth(h: HealthInput): Health {
  if (h.runs === 0) {
    return {
      level: 'quiet',
      title: 'Quiet',
      summary: 'No runs in the last 24 hours.',
      cause: h.lastRunAt ? 'If your agent should be busy, check that it is still running and that its API key is set.' : null,
      link: null,
    }
  }

  const problemRate = (h.withProblems / h.runs) * 100
  const failRate = (h.failed / h.runs) * 100
  // Far above normal: doubled, 2+ points up, and unlikely (<1%) at the normal rate. Failures are a
  // subset of problems, so the problem baseline is a safe (generous) normal rate for failures too.
  const aboveNormal = (k: number, ratePct: number) => {
    if (h.baselineRate == null) return false
    const b = Math.max(h.baselineRate, 0.5)
    return ratePct >= 2 && ratePct >= b * 2 && ratePct - b >= 2 && binomialTail(k, h.runs, b / 100) < 0.01
  }
  const crosses = (k: number, ratePct: number, bar: number) => ratePct >= bar && (wilsonLower(k, h.runs) * 100 >= bar || aboveNormal(k, ratePct))

  const level: HealthLevel =
    crosses(h.failed, failRate, 10) || crosses(h.withProblems, problemRate, 25)
      ? 'failing'
      : crosses(h.withProblems, problemRate, 5) || h.newIssues > 0 || aboveNormal(h.withProblems, problemRate)
        ? 'degraded'
        : 'healthy'

  const when = WINDOW_LABEL[h.window]
  const runsText = `${h.runs} ${h.runs === 1 ? 'run' : 'runs'}`
  let summary =
    h.withProblems === 0
      ? `${runsText} in ${when}, none with a problem.`
      : `${pct(problemRate)} of runs in ${when} had a problem (${h.withProblems} of ${h.runs}).`
  if (h.withProblems > 0 && h.baselineRate != null) summary = summary.replace(/\.$/, `; usually ${pct(h.baselineRate)}.`)

  let cause: string | null = null
  let link: Health['link'] = null
  const tool = h.worstTool
  if (level !== 'healthy' && tool && tool.failed >= 2 && tool.failed / tool.calls >= 0.1) {
    cause = `Biggest cause: ${tool.name} failed in ${pct((tool.failed / tool.calls) * 100)} of its calls.`
    link = { kind: 'tool', name: tool.name }
  } else if (level !== 'healthy' && h.topIssue) {
    cause = `Biggest cause: ${h.topIssue.title} (${h.topIssue.runs} ${h.topIssue.runs === 1 ? 'run' : 'runs'}).`
    link = { kind: 'issue', id: h.topIssue.id }
  } else if (h.newIssues > 0) {
    cause = `${h.newIssues} new ${h.newIssues === 1 ? 'issue' : 'issues'} appeared.`
  }

  return { level, title: { failing: 'Failing', degraded: 'Degraded', healthy: 'Healthy' }[level], summary, cause, link }
}

/** One-sided 95% Wilson lower bound for k successes in n trials, as a share (0–1). */
export function wilsonLower(k: number, n: number, z = 1.645): number {
  if (n <= 0) return 0
  const p = k / n
  const z2 = z * z
  return Math.max(0, (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n))
}

/** P(X >= k) for X ~ Binomial(n, p). Exact up to 5,000 runs, normal approximation above. */
export function binomialTail(k: number, n: number, p: number): number {
  if (k <= 0) return 1
  if (k > n) return 0
  if (p <= 0) return 0
  if (p >= 1) return 1
  if (n > 5000) {
    const mu = n * p
    const sd = Math.sqrt(n * p * (1 - p))
    const z = (k - 0.5 - mu) / sd
    return 0.5 * erfc(z / Math.SQRT2)
  }
  // 1 - P(X <= k-1), summing the pmf in log space.
  let logPmf = n * Math.log1p(-p) // P(X = 0)
  let below = Math.exp(logPmf)
  for (let i = 1; i < k; i++) {
    logPmf += Math.log((n - i + 1) / i) + Math.log(p) - Math.log1p(-p)
    below += Math.exp(logPmf)
  }
  return Math.max(0, 1 - below)
}

function erfc(x: number): number {
  // Numerical Recipes erfc, |error| < 1.2e-7.
  const t = 1 / (1 + 0.5 * Math.abs(x))
  const y = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))))
  return x >= 0 ? y : 2 - y
}
