import { describe, expect, it } from 'vitest'
import { assessHealth, binomialTail, wilsonLower, type HealthInput } from '@/lib/health'

const base: HealthInput = { window: '1h', runs: 100, failed: 0, withProblems: 0, baselineRate: 2, lastRunAt: new Date(), worstTool: null, topIssue: null, newIssues: 0 }

describe('assessHealth', () => {
  it('is quiet with no recent runs', () => {
    expect(assessHealth({ ...base, runs: 0 }).level).toBe('quiet')
  })
  it('is healthy when nothing is wrong', () => {
    const h = assessHealth(base)
    expect(h.level).toBe('healthy')
    expect(h.summary).toBe('100 runs in the last hour, none with a problem.')
    expect(h.cause).toBeNull()
  })
  it('is failing at 10% outright failures or 25% problems, and names the worst tool', () => {
    expect(assessHealth({ ...base, failed: 10, withProblems: 10 }).level).toBe('failing')
    const h = assessHealth({ ...base, withProblems: 30, worstTool: { name: 'lookup_order', calls: 50, failed: 9 } })
    expect(h.level).toBe('failing')
    expect(h.summary).toBe('30% of runs in the last hour had a problem (30 of 100); usually 2%.')
    expect(h.cause).toBe('Biggest cause: lookup_order failed in 18% of its calls.')
    expect(h.link).toEqual({ kind: 'tool', name: 'lookup_order' })
  })
  it('is degraded at 5% problems, a new issue, or a doubled problem rate, when the evidence is there', () => {
    expect(assessHealth({ ...base, withProblems: 8 }).level).toBe('degraded') // 8% vs usually 2%: p ≈ 0.002
    expect(assessHealth({ ...base, newIssues: 1 }).level).toBe('degraded')
    expect(assessHealth({ ...base, withProblems: 5, baselineRate: 1 }).level).toBe('degraded') // p ≈ 0.003
    expect(assessHealth({ ...base, withProblems: 3, baselineRate: 2 }).level).toBe('healthy')
    // Sure it's above 5% with no baseline: 1,000 runs at 8%.
    expect(assessHealth({ ...base, runs: 1000, withProblems: 80, baselineRate: null }).level).toBe('degraded')
  })
  it('does not raise the alarm on a few unlucky runs', () => {
    // 1 problem in 12 runs is "8%", but routine for an agent that usually has 2%.
    expect(assessHealth({ ...base, runs: 12, withProblems: 1 }).level).toBe('healthy')
    expect(assessHealth({ ...base, runs: 12, withProblems: 1, failed: 1, baselineRate: null }).level).toBe('healthy')
    // 6 of 100 against a normal 2% could be chance (p ≈ 0.016).
    expect(assessHealth({ ...base, withProblems: 6 }).level).toBe('healthy')
  })
  it('has correct statistics helpers', () => {
    expect(binomialTail(3, 20, 0.02)).toBeCloseTo(0.0071, 3)
    expect(binomialTail(0, 20, 0.02)).toBe(1)
    expect(binomialTail(700, 10_000, 0.05)).toBeLessThan(1e-10)
    expect(wilsonLower(10, 100)).toBeCloseTo(0.0605, 2)
    expect(wilsonLower(0, 0)).toBe(0)
  })
  it('falls back to the top issue when no tool stands out', () => {
    const h = assessHealth({ ...base, withProblems: 8, topIssue: { id: 'i1', title: 'Truncated response from gpt-4o', runs: 8 } })
    expect(h.cause).toBe('Biggest cause: Truncated response from gpt-4o (8 runs).')
    expect(h.link).toEqual({ kind: 'issue', id: 'i1' })
  })
})
