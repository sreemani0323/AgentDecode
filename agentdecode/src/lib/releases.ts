/**
 * Release comparison: "did my last deploy make the agent worse?"
 *
 * Pure functions, unit-tested. A change only counts when it is both large enough to matter and
 * unlikely to be chance, so a handful of unlucky runs right after a deploy doesn't cry wolf:
 *
 *   - each release needs at least MIN_RUNS runs before we judge it ("too early" otherwise);
 *   - problem and failure rates use a two-proportion z-test (|z| >= 1.96, about 95% confidence)
 *     and must move by at least 2 percentage points;
 *   - speed (slowest 5%) and cost per run are judged from MIN_RUNS_SPEED_COST runs per release, and
 *     must move by at least 25% AND clear a significance test:
 *     the p95s' confidence intervals (from order statistics, no assumption about the latency
 *     distribution) must not overlap, and cost uses a Welch z-test on the per-run mean. Without
 *     those inputs, speed and cost are not judged. A p95 from 20 runs is mostly noise: judging it
 *     on the 25% rule alone said "worse" in a third of releases where nothing changed
 *     (validation/stats.ts, VALIDATION.md).
 */

export const MIN_RUNS = 20
/** Speed and cost are only judged from this many runs per release: below it, tails and means are too noisy. */
export const MIN_RUNS_SPEED_COST = 50

export interface ReleaseStat {
  release: string
  firstSeen: Date
  lastSeen: Date
  runs: number
  failed: number
  problems: number
  p95: number | null
  /** Confidence interval of p95 (see p95Quantiles); speed is only judged when both are known. */
  p95Lo?: number | null
  p95Hi?: number | null
  costPerRun: number
  /** Sample standard deviation of per-run cost; cost is only judged when known. */
  costSd?: number | null
}

/**
 * Two non-overlapping intervals at this z is roughly a 5% two-sided test when the two releases have
 * similar spread (Payton et al. 2003: ~84% intervals).
 */
export const P95_Z = 1.4
/**
 * Which quantiles bound p95 for n runs: the order-statistic (binomial) interval
 * 0.95 ± z·sqrt(0.95·0.05/n), clamped to [0, 1]. The SQL uses the same formula.
 */
export function p95Quantiles(n: number, z = P95_Z): [number, number] {
  const h = z * Math.sqrt((0.95 * 0.05) / Math.max(n, 1))
  return [Math.max(0, 0.95 - h), Math.min(1, 0.95 + h)]
}

/** Welch z for two means. 0 when it can't be computed. */
export function welchZ(m1: number, sd1: number, n1: number, m2: number, sd2: number, n2: number): number {
  const se = Math.sqrt((sd1 * sd1) / n1 + (sd2 * sd2) / n2)
  return se > 0 ? (m2 - m1) / se : 0
}

export type Verdict = 'worse' | 'better' | 'same' | 'too_early'

export interface Change {
  metric: 'problems' | 'failed' | 'p95' | 'cost'
  label: string
  from: number
  to: number
  /** worse = higher, for every metric here. */
  direction: 'worse' | 'better'
}

export interface Comparison {
  verdict: Verdict
  changes: Change[]
  /** One sentence for people, e.g. "Worse than 1.4: runs with problems rose from 2% to 11%." */
  summary: string
}

export const rate = (n: number, of: number) => (of > 0 ? (n / of) * 100 : 0)

/** Two-proportion z statistic for x1/n1 vs x2/n2 (pooled). 0 when it can't be computed. */
export function zScore(x1: number, n1: number, x2: number, n2: number): number {
  if (n1 === 0 || n2 === 0) return 0
  const p = (x1 + x2) / (n1 + n2)
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2))
  if (se === 0) return 0
  return (x2 / n2 - x1 / n1) / se
}

const fmtRate = (r: number) => `${r < 10 && r % 1 ? r.toFixed(1) : Math.round(r)}%`

/** Compare `head` (the newer release) with `base` (the one before it). */
export function compareReleases(base: ReleaseStat, head: ReleaseStat): Comparison {
  if (base.runs < MIN_RUNS || head.runs < MIN_RUNS) {
    const short = head.runs < MIN_RUNS ? head : base
    return {
      verdict: 'too_early',
      changes: [],
      summary: `Too early to compare: ${short.release} has ${short.runs} of the ${MIN_RUNS} runs needed.`,
    }
  }

  const changes: Change[] = []
  const proportion = (metric: 'problems' | 'failed', label: string, x1: number, x2: number) => {
    const from = rate(x1, base.runs)
    const to = rate(x2, head.runs)
    if (Math.abs(zScore(x1, base.runs, x2, head.runs)) >= 1.96 && Math.abs(to - from) >= 2) {
      changes.push({ metric, label, from, to, direction: to > from ? 'worse' : 'better' })
    }
  }
  proportion('problems', 'Runs with problems', base.problems, head.problems)
  proportion('failed', 'Failed runs', base.failed, head.failed)

  const relative = (metric: 'p95' | 'cost', label: string, from: number | null, to: number | null, significant: boolean) => {
    if (from == null || to == null || from <= 0 || !significant || base.runs < MIN_RUNS_SPEED_COST || head.runs < MIN_RUNS_SPEED_COST) return
    if (Math.abs(to - from) / from >= 0.25) changes.push({ metric, label, from, to, direction: to > from ? 'worse' : 'better' })
  }
  const known = (v: number | null | undefined): v is number => v != null && Number.isFinite(v)
  const p95Apart =
    known(base.p95Lo) && known(base.p95Hi) && known(head.p95Lo) && known(head.p95Hi) && (head.p95Lo > base.p95Hi || head.p95Hi < base.p95Lo)
  relative('p95', 'Slowest 5% of runs', base.p95, head.p95, p95Apart)
  const costSignificant =
    known(base.costSd) && known(head.costSd) && Math.abs(welchZ(base.costPerRun, base.costSd, base.runs, head.costPerRun, head.costSd, head.runs)) >= 1.96
  relative('cost', 'Cost per run', base.costPerRun, head.costPerRun, costSignificant)

  const worse = changes.filter((c) => c.direction === 'worse')
  const better = changes.filter((c) => c.direction === 'better')
  // Quality (problems, failures) outweighs speed and cost when they disagree.
  const quality = (c: Change) => c.metric === 'problems' || c.metric === 'failed'
  const verdict: Verdict = worse.some(quality) ? 'worse' : better.some(quality) ? 'better' : worse.length ? 'worse' : better.length ? 'better' : 'same'

  const lead = (verdict === 'worse' ? worse : better).sort((a, b) => Number(quality(b)) - Number(quality(a)))[0]
  const summary =
    verdict === 'same'
      ? `No clear change from ${base.release}.`
      : `${verdict === 'worse' ? 'Worse' : 'Better'} than ${base.release}: ${lead.label.toLowerCase()} ${lead.to > lead.from ? 'rose' : 'fell'} from ${describe(lead, lead.from)} to ${describe(lead, lead.to)}.`
  return { verdict, changes, summary }
}

function describe(c: Change, v: number) {
  if (c.metric === 'problems' || c.metric === 'failed') return fmtRate(v)
  if (c.metric === 'cost') return `$${v < 0.01 ? v.toFixed(4) : v.toFixed(2)}`
  return v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${Math.round(v)}ms`
}

/**
 * Two runs' steps side by side, aligned until they diverge. Returns the index of the first step
 * whose name differs, or -1 if one is a prefix of the other and the lengths match.
 */
export function firstDivergence(a: string[], b: string[]): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i
  return a.length === b.length ? -1 : n
}
