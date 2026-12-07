/**
 * Detector accuracy on the labelled scenarios: every scenario is built with many seeds, sent
 * through the real parser (parseNativeBatch) and the real detectors, and compared with its labels.
 *
 *   npx tsx validation/detect.ts [seedsPerScenario=50] [--set dev|holdout|holdout2] [--json out.json]
 */
import { runDetectors } from './detect-core'
import { HOLDOUT } from './holdout'
import { HOLDOUT2 } from './holdout2'
import { rng, SCENARIOS as DEV, type Label } from './scenarios'

const SEEDS = Number(process.argv[2]) || 50
const SET = process.argv.includes('--set') ? process.argv[process.argv.indexOf('--set') + 1] : 'dev'
const SCENARIOS = SET === 'holdout' ? HOLDOUT : SET === 'holdout2' ? HOLDOUT2 : DEV
const jsonOut = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null

const TYPES = ['exception', 'tool_loop', 'runaway', 'empty_output', 'truncated', 'slow_llm', 'cost_spike', 'false_success'] as const
type T = (typeof TYPES)[number]
const conf = Object.fromEntries(TYPES.map((t) => [t, { tp: 0, fp: 0, fn: 0 }])) as Record<T, { tp: number; fp: number; fn: number }>
const perScenario: { id: string; group: string; expect: Label[]; runs: number; exact: number; got: Record<string, number> }[] = []
let anyFault = 0, anyFaultCaught = 0, clean = 0, cleanFlagged = 0

for (const sc of SCENARIOS) {
  const row = { id: sc.id, group: sc.group, expect: sc.expect, runs: 0, exact: 0, got: {} as Record<string, number> }
  for (let seed = 1; seed <= SEEDS; seed++) {
    const r = rng(seed * 7919 + sc.id.length)
    const got = runDetectors(sc.build(`${sc.id}-${seed}`, r))
    row.runs++
    for (const g of got) row.got[g] = (row.got[g] ?? 0) + 1
    const want = new Set(sc.expect.filter((l): l is T => (TYPES as readonly string[]).includes(l)))
    for (const t of TYPES) {
      if (want.has(t) && got.has(t)) conf[t].tp++
      else if (!want.has(t) && got.has(t)) conf[t].fp++
      else if (want.has(t) && !got.has(t)) conf[t].fn++
    }
    if ([...want].every((t) => got.has(t)) && [...got].every((g) => want.has(g as T)) && !sc.expect.includes('wrong_answer')) row.exact++
    if (sc.expect.length) {
      anyFault++
      if (got.size) anyFaultCaught++
    } else {
      clean++
      if (got.size) cleanFlagged++
    }
  }
  perScenario.push(row)
}

const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—')
console.log(`\n${SCENARIOS.length} scenarios × ${SEEDS} seeds = ${SCENARIOS.length * SEEDS} runs\n`)
console.log('scenario'.padEnd(34), 'expected'.padEnd(28), 'exact'.padStart(7), ' detected')
for (const r of perScenario) {
  const got = Object.entries(r.got).map(([k, v]) => `${k}${v === r.runs ? '' : `(${v})`}`).join(', ') || '—'
  console.log(r.id.padEnd(34), (r.expect.join('+') || '(clean)').padEnd(28), pct(r.exact, r.runs).padStart(7), ' ', got)
}
console.log('\nissue type'.padEnd(18), 'TP'.padStart(5), 'FP'.padStart(5), 'FN'.padStart(5), 'precision'.padStart(10), 'recall'.padStart(8), 'F1'.padStart(7))
const metrics = TYPES.map((t) => {
  const { tp, fp, fn } = conf[t]
  const p = tp + fp ? tp / (tp + fp) : NaN, rc = tp + fn ? tp / (tp + fn) : NaN
  const f1 = p + rc ? (2 * p * rc) / (p + rc) : NaN
  console.log(t.padEnd(17), String(tp).padStart(5), String(fp).padStart(5), String(fn).padStart(5), (isNaN(p) ? '—' : p.toFixed(3)).padStart(10), (isNaN(rc) ? '—' : rc.toFixed(3)).padStart(8), (isNaN(f1) ? '—' : f1.toFixed(3)).padStart(7))
  return { type: t, tp, fp, fn, precision: p, recall: rc, f1 }
})
console.log(`\nFaulty runs flagged with any problem: ${pct(anyFaultCaught, anyFault)} (${anyFaultCaught}/${anyFault})`)
console.log(`Clean runs flagged (false alarms):    ${pct(cleanFlagged, clean)} (${cleanFlagged}/${clean})`)
if (jsonOut) {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(jsonOut, JSON.stringify({ seeds: SEEDS, perScenario, metrics, anyFault, anyFaultCaught, clean, cleanFlagged }, null, 2))
}
