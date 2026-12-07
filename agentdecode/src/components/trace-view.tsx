'use client'

import clsx from 'clsx'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useMemo, useState } from 'react'
import type { IssueType, SpanKind } from '@/db/schema'
import { fmtCost, fmtDuration, fmtNumber } from '@/lib/format'
import { Payload } from './payload'
import { Facts, IssueTypeTag, KIND_LABEL } from './ui'

export interface ViewSpan {
  spanId: string
  parentSpanId: string | null
  name: string
  kind: SpanKind
  status: 'ok' | 'error'
  statusMessage: string | null
  startedAt: string
  endedAt: string | null
  durationMs: number | null
  model: string | null
  provider: string | null
  input: unknown
  output: unknown
  inputTokens: number | null
  outputTokens: number | null
  costUsd: number | null
  attributes: Record<string, unknown>
}

export interface ViewFinding {
  issueId: string
  type: IssueType
  title: string
  spanId: string
  message: string | null
}

type Node = ViewSpan & { depth: number; children: Node[]; findings: ViewFinding[] }

function buildTree(spans: ViewSpan[], findings: ViewFinding[]): Node[] {
  const byId = new Map<string, Node>()
  for (const s of spans) byId.set(s.spanId, { ...s, depth: 0, children: [], findings: [] })
  for (const f of findings) byId.get(f.spanId)?.findings.push(f)
  const roots: Node[] = []
  for (const n of byId.values()) {
    const parent = n.parentSpanId ? byId.get(n.parentSpanId) : undefined
    if (parent && parent !== n) parent.children.push(n)
    else roots.push(n)
  }
  const sort = (a: Node, b: Node) => a.startedAt.localeCompare(b.startedAt)
  const walk = (list: Node[], depth: number) => {
    list.sort(sort)
    for (const n of list) {
      n.depth = depth
      walk(n.children, depth + 1)
    }
  }
  walk(roots, 0)
  return roots
}

export function TraceView({ spans, findings, traceStart, traceEnd }: { spans: ViewSpan[]; findings: ViewFinding[]; traceStart: string; traceEnd: string | null }) {
  const roots = useMemo(() => buildTree(spans, findings), [spans, findings])
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()

  const rows = useMemo(() => {
    const out: Node[] = []
    const visit = (n: Node) => {
      out.push(n)
      if (!collapsed.has(n.spanId)) n.children.forEach(visit)
    }
    roots.forEach(visit)
    return out
  }, [roots, collapsed])

  const firstFlagged = rows.find((r) => r.findings.length || r.status === 'error')
  const selectedId = params.get('span') ?? firstFlagged?.spanId ?? rows[0]?.spanId
  const selected = rows.find((r) => r.spanId === selectedId) ?? rows[0]

  const select = useCallback(
    (id: string) => {
      const next = new URLSearchParams(params.toString())
      next.set('span', id)
      router.replace(`${pathname}?${next.toString()}`, { scroll: false })
    },
    [params, pathname, router],
  )

  const t0 = new Date(traceStart).getTime()
  const endTimes = spans.map((s) => (s.endedAt ? new Date(s.endedAt).getTime() : new Date(s.startedAt).getTime()))
  const t1 = Math.max(traceEnd ? new Date(traceEnd).getTime() : 0, ...endTimes, t0 + 1)
  const total = t1 - t0

  const onKey = (e: React.KeyboardEvent) => {
    const i = rows.findIndex((r) => r.spanId === selected?.spanId)
    if (e.key === 'ArrowDown' && i < rows.length - 1) {
      e.preventDefault()
      select(rows[i + 1].spanId)
    } else if (e.key === 'ArrowUp' && i > 0) {
      e.preventDefault()
      select(rows[i - 1].spanId)
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && selected?.children.length) {
      e.preventDefault()
      setCollapsed((c) => {
        const n = new Set(c)
        if (e.key === 'ArrowLeft') n.add(selected.spanId)
        else n.delete(selected.spanId)
        return n
      })
    }
  }

  if (spans.length === 0) return <div className="panel p-6 text-muted">This run has no steps recorded yet. Steps appear as your agent sends them.</div>

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] items-start">
      <div className="panel overflow-hidden">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(120px,42%)] text-[12px] text-muted border-b border-line px-3 py-2">
          <span>Step</span>
          <span className="flex justify-between num">
            <span>0</span>
            <span>{fmtDuration(total / 2)}</span>
            <span>{fmtDuration(total)}</span>
          </span>
        </div>
        <div role="tree" aria-label="Steps in this run" tabIndex={0} onKeyDown={onKey} className="max-h-[70vh] overflow-y-auto focus:outline-none">
          {rows.map((n) => {
            const start = new Date(n.startedAt).getTime() - t0
            const dur = n.durationMs ?? (n.endedAt ? new Date(n.endedAt).getTime() - new Date(n.startedAt).getTime() : t1 - new Date(n.startedAt).getTime())
            const left = (start / total) * 100
            const width = Math.max(0.6, (dur / total) * 100)
            const isSel = n.spanId === selected?.spanId
            const flagged = n.findings.length > 0
            return (
              <div
                key={n.spanId}
                role="treeitem"
                aria-selected={isSel}
                aria-expanded={n.children.length ? !collapsed.has(n.spanId) : undefined}
                onClick={() => select(n.spanId)}
                className={clsx(
                  'grid grid-cols-[minmax(0,1fr)_minmax(120px,42%)] items-center gap-2 px-3 h-9 cursor-pointer border-l-[3px]',
                  isSel ? 'bg-sunk border-l-focus' : 'border-l-transparent hover:bg-sunk/60',
                )}
              >
                <div className="flex items-center min-w-0 text-[14px]" style={{ paddingLeft: n.depth * 14 }}>
                  {n.children.length ? (
                    <button
                      type="button"
                      aria-label={collapsed.has(n.spanId) ? 'Expand' : 'Collapse'}
                      className="w-5 h-5 -ml-1 mr-0.5 text-muted hover:text-ink text-[11px] shrink-0"
                      onClick={(e) => {
                        e.stopPropagation()
                        setCollapsed((c) => {
                          const s = new Set(c)
                          if (s.has(n.spanId)) s.delete(n.spanId)
                          else s.add(n.spanId)
                          return s
                        })
                      }}
                    >
                      {collapsed.has(n.spanId) ? '▸' : '▾'}
                    </button>
                  ) : (
                    <span className="w-5 mr-0.5 shrink-0" />
                  )}
                  <span className="w-[68px] shrink-0 text-[12px] text-muted">{KIND_LABEL[n.kind]}</span>
                  <span className={clsx('truncate', (n.status === 'error' || flagged) && 'text-signal-ink font-semibold')}>{n.name}</span>
                  {(n.status === 'error' || flagged) && <span className="sr-only">{n.status === 'error' ? ' (failed)' : ' (problem found)'}</span>}
                </div>
                <div className="relative h-3.5">
                  <div
                    className={clsx('absolute top-0 h-full rounded-sm', n.status === 'error' ? 'bg-signal' : flagged ? 'bg-signal/60' : 'bg-bar/45', !n.endedAt && 'opacity-50')}
                    style={{ left: `${Math.min(left, 99.4)}%`, width: `${Math.min(width, 100 - Math.min(left, 99.4))}%` }}
                  />
                  <span
                    className="absolute top-1/2 -translate-y-1/2 text-[12px] num text-muted whitespace-nowrap"
                    style={left + width > 70 ? { right: `${100 - left + 1}%` } : { left: `calc(${left + width}% + 4px)` }}
                  >
                    {fmtDuration(dur)}
                  </span>
                </div>
              </div>
            )
          })}
        </div>
        <p className="border-t border-line px-3 py-2 text-[12px] text-muted">Click the list, then use the up and down arrow keys to move between steps, left and right to fold.</p>
      </div>

      {selected && <SpanDetail span={selected} />}
    </div>
  )
}

function SpanDetail({ span }: { span: Node }) {
  const [tab, setTab] = useState<'io' | 'attrs'>('io')
  const facts = [
    { label: 'Type', value: KIND_LABEL[span.kind] },
    { label: 'Time', value: fmtDuration(span.durationMs) },
    ...(span.model ? [{ label: 'Model', value: span.model, title: span.model }] : []),
    ...(span.inputTokens != null ? [{ label: 'Tokens in', value: fmtNumber(span.inputTokens) }] : []),
    ...(span.outputTokens != null ? [{ label: 'Tokens out', value: fmtNumber(span.outputTokens) }] : []),
    ...(span.costUsd != null ? [{ label: 'Cost', value: fmtCost(span.costUsd) }] : []),
    ...(span.attributes?.finish_reason ? [{ label: 'Stopped because', value: String(span.attributes.finish_reason) }] : []),
  ]
  return (
    <div className="panel lg:sticky lg:top-4 min-w-0">
      <div className="px-5 pt-4 pb-4 border-b border-line">
        <h2 className="text-[17px] font-bold break-words">{span.name}</h2>
        {(span.status === 'error' || !span.endedAt) && (
          <p className={clsx('text-[13px] mt-0.5', span.status === 'error' ? 'text-signal-ink font-semibold' : 'text-muted')}>
            {span.status === 'error' ? 'This step failed' : 'Still running'}
          </p>
        )}
        <Facts items={facts} className="mt-3" />
      </div>

      {(span.status === 'error' || span.findings.length > 0) && (
        <div className="px-5 py-4 border-b border-line space-y-3">
          {span.status === 'error' && span.statusMessage && (
            <div className="rounded-md border-l-[3px] border-signal bg-signal/[0.06] px-3 py-2.5">
              <div className="text-[13px] font-semibold text-signal-ink">Error message</div>
              <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-[13px]">{span.statusMessage}</pre>
            </div>
          )}
          {span.findings
            .filter((f) => f.type !== 'exception')
            .map((f) => (
              <a key={f.issueId} href={`../issues/${f.issueId}`} className="block rounded-md border-l-[3px] border-signal bg-signal/[0.06] px-3 py-2.5 hover:bg-signal/10">
                <span className="flex items-center gap-2">
                  <IssueTypeTag type={f.type} />
                  <span className="font-semibold">{f.title}</span>
                </span>
                {f.message && <span className="block text-[13px] text-muted mt-1">{f.message}</span>}
              </a>
            ))}
        </div>
      )}

      <div role="tablist" aria-label="Step details" className="flex gap-1 px-5 border-b border-line">
        {(['io', 'attrs'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={clsx('px-1 mr-4 h-10 text-[14px] -mb-px border-b-2', tab === t ? 'border-ink font-semibold' : 'border-transparent text-muted hover:text-ink')}
          >
            {t === 'io' ? 'Input and output' : 'All fields'}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="p-5 space-y-5 max-h-[60vh] overflow-y-auto">
        {tab === 'io' ? (
          <>
            <section>
              <h3 className="text-[13px] font-semibold text-muted mb-1.5">Input</h3>
              <Payload value={span.input} />
            </section>
            <section>
              <h3 className="text-[13px] font-semibold text-muted mb-1.5">Output</h3>
              <Payload value={span.output} />
            </section>
          </>
        ) : (
          <Payload value={{ span_id: span.spanId, parent_span_id: span.parentSpanId, started_at: span.startedAt, ended_at: span.endedAt, provider: span.provider, ...span.attributes }} />
        )}
      </div>
    </div>
  )
}
