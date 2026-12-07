/**
 * "Is my agent OK right now?" in one line. Pure, so the rules are unit-tested and documented
 * in one place (docs: "The health line").
 *
 *   Failing   10%+ of recent runs failed outright, or 25%+ had any problem
 *   Degraded  5%+ had a problem, a new issue appeared, or the problem rate doubled vs. the week before
 *   Healthy   otherwise
 *   Quiet     no runs in the last 24 hours (nothing to judge; maybe the agent stopped sending)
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
  const doubled = h.baselineRate != null && problemRate >= 2 && problemRate >= h.baselineRate * 2 && problemRate - h.baselineRate >= 2

  const level: HealthLevel =
    failRate >= 10 || problemRate >= 25 ? 'failing' : problemRate >= 5 || h.newIssues > 0 || doubled ? 'degraded' : 'healthy'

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
