import { describe, expect, it } from 'vitest'
import { assessHealth, type HealthInput } from '@/lib/health'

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
  it('is degraded at 5% problems, a new issue, or a doubled problem rate', () => {
    expect(assessHealth({ ...base, withProblems: 6 }).level).toBe('degraded')
    expect(assessHealth({ ...base, newIssues: 1 }).level).toBe('degraded')
    expect(assessHealth({ ...base, withProblems: 4, baselineRate: 1 }).level).toBe('degraded')
    expect(assessHealth({ ...base, withProblems: 3, baselineRate: 2 }).level).toBe('healthy')
  })
  it('falls back to the top issue when no tool stands out', () => {
    const h = assessHealth({ ...base, withProblems: 8, topIssue: { id: 'i1', title: 'Truncated response from gpt-4o', runs: 8 } })
    expect(h.cause).toBe('Biggest cause: Truncated response from gpt-4o (8 runs).')
    expect(h.link).toEqual({ kind: 'issue', id: 'i1' })
  })
})
