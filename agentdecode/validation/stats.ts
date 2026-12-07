/**
 * Calibration of the two "is it worse?" judgements, by Monte Carlo over the real functions:
 *
 *  1. Release comparison (compareReleases): how often does it say "worse" when nothing changed
 *     (A/A false alarm), and how often does it catch a real regression (power)?
 *  2. Health line (assessHealth): how often does a steady, healthy agent show Degraded/Failing,
 *     and how quickly does a real incident show?
 *
 *   npx tsx validation/stats.ts [trials=2000] [--json out.json]
 */
import { assessHealth } from '@/lib/health'
import { compareReleases, p95Quantiles, type ReleaseStat } from '@/lib/releases'
import { rng } from './scenarios'

const TRIALS = Number(process.argv[2]) || 2000
const jsonOut = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null
const r = rng(20261208)

const binom = (n: number, p: number) => {
  let k = 0
  for (let i = 0; i < n; i++) if (r() < p) k++
  return k
}
const normal = () => Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r())
const lognormal = (median: number, sigma: number) => median * Math.exp(sigma * normal())
/** Same as Postgres percentile_cont (linear interpolation). */
function quantile(xs: number[], q: number) {
  const s = xs.slice().sort((a, b) => a - b)
  const pos = (s.length - 1) * q
  const lo = Math.floor(pos)
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (pos - lo)
}

interface Agent {
  problemRate: number // share of runs with any problem
  failRate: number // share of runs that failed outright (subset of problems)
  latencyMedianMs: number
  latencySigma: number
  costMedian: number
  costSigma: number
}
const HEALTHY: Agent = { problemRate: 0.05, failRate: 0.01, latencyMedianMs: 4000, latencySigma: 0.6, costMedian: 0.004, costSigma: 0.5 }

function release(name: string, a: Agent, n: number): ReleaseStat {
  const failed = binom(n, a.failRate)
  const otherProblems = binom(n - failed, (a.problemRate - a.failRate) / (1 - a.failRate))
  const lat = Array.from({ length: n }, () => lognormal(a.latencyMedianMs, a.latencySigma))
  const costs = Array.from({ length: n }, () => lognormal(a.costMedian, a.costSigma))
  const mean = costs.reduce((x, y) => x + y, 0) / n
  const sd = Math.sqrt(costs.reduce((x, y) => x + (y - mean) ** 2, 0) / (n - 1))
  const [qlo, qhi] = p95Quantiles(n)
  const base = { release: name, firstSeen: new Date(), lastSeen: new Date(), runs: n, failed, problems: failed + otherProblems, p95: quantile(lat, 0.95), costPerRun: mean }
  // OLD_RULES=1 reproduces the comparison before significance tests (no interval, no sd).
  return process.env.OLD_RULES ? base : { ...base, p95Lo: quantile(lat, qlo), p95Hi: quantile(lat, qhi), costSd: sd }
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`
const out: Record<string, unknown> = { trials: TRIALS }

// ─── 1a. A/A: same agent in both releases ──────────────────────────────────
console.log(`\n1a. Release comparison, A/A (nothing changed). ${TRIALS} trials per cell.`)
console.log('    Share of comparisons that say "worse", and which metric triggered it.\n')
console.log('runs/release'.padEnd(14), 'P(worse)'.padStart(9), 'P(better)'.padStart(10), '  by problems', ' by failed', '  by p95', '  by cost')
const aa: unknown[] = []
for (const n of [20, 50, 100, 200, 500, 1000]) {
  let worse = 0, better = 0
  const by = { problems: 0, failed: 0, p95: 0, cost: 0 }
  for (let t = 0; t < TRIALS; t++) {
    const c = compareReleases(release('1.0', HEALTHY, n), release('1.1', HEALTHY, n))
    if (c.verdict === 'worse') worse++
    if (c.verdict === 'better') better++
    for (const ch of c.changes) if (ch.direction === 'worse') by[ch.metric]++
  }
  aa.push({ n, worse: worse / TRIALS, better: better / TRIALS, by: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v / TRIALS])) })
  console.log(String(n).padEnd(14), pct(worse / TRIALS).padStart(9), pct(better / TRIALS).padStart(10), pct(by.problems / TRIALS).padStart(13), pct(by.failed / TRIALS).padStart(10), pct(by.p95 / TRIALS).padStart(8), pct(by.cost / TRIALS).padStart(9))
}
out.releaseAA = aa

// ─── 1b. Power: the problem rate really went up ────────────────────────────
console.log(`\n1b. Release comparison, power: P(verdict "worse") when the problem rate rose from 5% by Δ points.\n`)
const deltas = [2, 5, 10, 20]
console.log('runs/release'.padEnd(14), ...deltas.map((d) => `+${d} pts`.padStart(9)))
const power: unknown[] = []
for (const n of [20, 50, 100, 200, 500, 1000]) {
  const row: number[] = []
  for (const d of deltas) {
    let worse = 0
    const head = { ...HEALTHY, problemRate: HEALTHY.problemRate + d / 100 }
    for (let t = 0; t < TRIALS; t++) if (compareReleases(release('1.0', HEALTHY, n), release('1.1', head, n)).verdict === 'worse') worse++
    row.push(worse / TRIALS)
  }
  power.push({ n, deltas, power: row })
  console.log(String(n).padEnd(14), ...row.map((p) => pct(p).padStart(9)))
}
out.releasePower = power

// ─── 1c. Latency/cost power: a 50% slowdown ────────────────────────────────
console.log(`\n1c. Release comparison: P("worse") when latency really rose 50%, and when cost really rose 50%.\n`)
const latCost: unknown[] = []
for (const n of [20, 50, 100, 200, 500]) {
  let lat = 0, cost = 0
  for (let t = 0; t < TRIALS; t++) {
    if (compareReleases(release('1.0', HEALTHY, n), release('1.1', { ...HEALTHY, latencyMedianMs: HEALTHY.latencyMedianMs * 1.5 }, n)).verdict === 'worse') lat++
    if (compareReleases(release('1.0', HEALTHY, n), release('1.1', { ...HEALTHY, costMedian: HEALTHY.costMedian * 1.5 }, n)).verdict === 'worse') cost++
  }
  latCost.push({ n, latency: lat / TRIALS, cost: cost / TRIALS })
  console.log(`${String(n).padEnd(14)} latency +50%: ${pct(lat / TRIALS).padStart(6)}   cost +50%: ${pct(cost / TRIALS).padStart(6)}`)
}
out.releaseLatCost = latCost

// ─── 2a. Health line: a steady agent, checked every hour for a week ────────
// The window is the last hour when it has 5+ runs, else the last 24 hours (as in the app).
// Baseline is the true rate (as if the 7 days before were the same agent). No new issues.
console.log(`\n2a. Health line for a steady agent (nothing wrong), one check per hour.`)
console.log('    Share of hourly checks that show Degraded or Failing.\n')
const rates = [0.01, 0.02, 0.05, 0.1]
console.log('runs/hour'.padEnd(11), ...rates.map((p) => `true ${pct(p)}`.padStart(12)))
const steady: unknown[] = []
for (const perHour of [1, 5, 20, 100, 1000]) {
  const row: { degraded: number; failing: number }[] = []
  for (const p of rates) {
    let degraded = 0, failing = 0
    const checks = Math.max(200, Math.floor(TRIALS / 2))
    for (let t = 0; t < checks; t++) {
      // Poisson-ish traffic: binomial over a fixed max keeps it simple and bounded.
      const hourRuns = binom(perHour * 2, 0.5)
      const use1h = hourRuns >= 5
      const runs = use1h ? hourRuns : binom(perHour * 48, 0.5)
      const problems = binom(runs, p)
      const failed = binom(problems, 0.2)
      const h = assessHealth({ window: use1h ? '1h' : '24h', runs, failed, withProblems: problems, baselineRate: p * 100, lastRunAt: new Date(), worstTool: null, topIssue: null, newIssues: 0 })
      if (h.level === 'degraded') degraded++
      if (h.level === 'failing') failing++
    }
    row.push({ degraded: degraded / checks, failing: failing / checks })
  }
  steady.push({ perHour, rates, row })
  console.log(String(perHour).padEnd(11), ...row.map((x) => `${pct(x.degraded + x.failing)}`.padStart(12)))
}
out.healthSteady = steady

// ─── 2b. Health line: a real incident ──────────────────────────────────────
console.log(`\n2b. Health line during a real incident: problem rate jumps from 2% to 15%.`)
console.log('    Share of hourly checks that show Degraded or Failing.\n')
const incident: unknown[] = []
for (const perHour of [1, 5, 20, 100, 1000]) {
  let flagged = 0
  const checks = Math.max(200, Math.floor(TRIALS / 2))
  for (let t = 0; t < checks; t++) {
    const hourRuns = binom(perHour * 2, 0.5)
    const use1h = hourRuns >= 5
    // In the 24h window only the last hour is the incident.
    const runs = use1h ? hourRuns : binom(perHour * 48, 0.5)
    const incidentRuns = use1h ? runs : Math.min(runs, hourRuns)
    const problems = binom(incidentRuns, 0.15) + binom(runs - incidentRuns, 0.02)
    const h = assessHealth({ window: use1h ? '1h' : '24h', runs, failed: binom(problems, 0.2), withProblems: problems, baselineRate: 2, lastRunAt: new Date(), worstTool: null, topIssue: null, newIssues: 0 })
    if (h.level !== 'healthy') flagged++
  }
  incident.push({ perHour, detected: flagged / checks })
  console.log(`${String(perHour).padEnd(11)} ${pct(flagged / checks)}`)
}
out.healthIncident = incident

if (jsonOut) {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(jsonOut, JSON.stringify(out, null, 2))
}
