import { describe, expect, it } from 'vitest'
import { compareReleases, firstDivergence, p95Quantiles, welchZ, zScore, type ReleaseStat } from '@/lib/releases'

const rel = (release: string, o: Partial<ReleaseStat> = {}): ReleaseStat => ({
  release, firstSeen: new Date(), lastSeen: new Date(), runs: 200, failed: 0, problems: 4, p95: 2000, p95Lo: 1800, p95Hi: 2300, costPerRun: 0.01, costSd: 0.004, ...o,
})

describe('compareReleases', () => {
  it('waits for enough runs before judging', () => {
    const c = compareReleases(rel('1.4'), rel('1.5', { runs: 7, problems: 5 }))
    expect(c.verdict).toBe('too_early')
    expect(c.summary).toBe('Too early to compare: 1.5 has 7 of the 20 runs needed.')
  })
  it('flags a real rise in problems', () => {
    const c = compareReleases(rel('1.4', { problems: 4 }), rel('1.5', { problems: 22 }))
    expect(c.verdict).toBe('worse')
    expect(c.summary).toBe('Worse than 1.4: runs with problems rose from 2% to 11%.')
  })
  it('ignores a small or likely-random change', () => {
    expect(compareReleases(rel('1.4', { problems: 4 }), rel('1.5', { problems: 6 })).verdict).toBe('same')
    expect(compareReleases(rel('1.4', { runs: 20, problems: 1 }), rel('1.5', { runs: 20, problems: 3 })).verdict).toBe('same')
  })
  it('reports improvements, and lets quality outweigh cost', () => {
    expect(compareReleases(rel('1.4', { problems: 30 }), rel('1.5', { problems: 4 })).verdict).toBe('better')
    const c = compareReleases(rel('1.4', { problems: 30, costPerRun: 0.01 }), rel('1.5', { problems: 4, costPerRun: 0.02 }))
    expect(c.verdict).toBe('better')
    expect(c.changes.map((x) => [x.metric, x.direction])).toEqual([['problems', 'better'], ['cost', 'worse']])
  })
  it('flags slower or costlier releases when quality holds', () => {
    const c = compareReleases(rel('1.4'), rel('1.5', { p95: 4000, p95Lo: 3500, p95Hi: 4600 }))
    expect(c.verdict).toBe('worse')
    expect(c.summary).toBe('Worse than 1.4: slowest 5% of runs rose from 2.0s to 4.0s.')
  })
  it('does not judge speed or cost on noise: overlapping intervals, no spread data, or under 50 runs', () => {
    // p95 up 30%, but the intervals overlap: could be chance.
    expect(compareReleases(rel('1.4'), rel('1.5', { p95: 2600, p95Lo: 2200, p95Hi: 3100 })).verdict).toBe('same')
    // No interval or spread known (older data): speed and cost are not judged.
    expect(compareReleases(rel('1.4', { p95Lo: null, p95Hi: null }), rel('1.5', { p95: 4000, p95Lo: null, p95Hi: null })).verdict).toBe('same')
    expect(compareReleases(rel('1.4', { costSd: null }), rel('1.5', { costPerRun: 0.02, costSd: null })).verdict).toBe('same')
    // Clear change, but only 30 runs each.
    expect(compareReleases(rel('1.4', { runs: 30, problems: 0 }), rel('1.5', { runs: 30, problems: 0, p95: 4000, p95Lo: 3500, p95Hi: 4600 })).verdict).toBe('same')
  })
})

describe('helpers', () => {
  it('bounds p95 by order statistics and tests means with Welch', () => {
    const [lo, hi] = p95Quantiles(100)
    expect(lo).toBeCloseTo(0.9195, 3)
    expect(hi).toBeCloseTo(0.9805, 3)
    expect(p95Quantiles(20)[1]).toBeLessThanOrEqual(1)
    expect(welchZ(0.01, 0.004, 200, 0.02, 0.004, 200)).toBeGreaterThan(20)
    expect(welchZ(1, 0, 10, 1, 0, 10)).toBe(0)
  })
  it('computes a two-proportion z score', () => {
    expect(zScore(4, 200, 22, 200)).toBeGreaterThan(3)
    expect(zScore(0, 0, 1, 10)).toBe(0)
  })
  it('finds where two runs diverge', () => {
    expect(firstDivergence(['agent', 'llm', 'lookup'], ['agent', 'llm', 'cancel'])).toBe(2)
    expect(firstDivergence(['a', 'b'], ['a', 'b'])).toBe(-1)
    expect(firstDivergence(['a'], ['a', 'b'])).toBe(1)
  })
})
