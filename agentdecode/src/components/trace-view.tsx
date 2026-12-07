'use client'

import clsx from 'clsx'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useMemo, useState } from 'react'
import type { IssueType, SpanKind } from '@/db/schema'
import { fmtCost, fmtDuration, fmtNumber } from '@/lib/format'
import { Payload } from './payload'
import { IssueTypeTag, kindClass, KIND_LABEL } from './ui'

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

  if (spans.length === 0) return <div className="panel p-6 text-sm text-muted">This trace has no spans yet.</div>

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] items-start">
      <div className="panel overflow-hidden">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(120px,42%)] text-2xs text-faint border-b border-line px-3 py-1.5">
          <span>Step</span>
          <span className="flex justify-between num">
            <span>0</span>
            <span>{fmtDuration(total / 2)}</span>
            <span>{fmtDuration(total)}</span>
          </span>
        </div>
        <div role="tree" aria-label="Spans" tabIndex={0} onKeyDown={onKey} className="max-h-[70vh] overflow-y-auto focus:outline-none">
          {rows.map((n) => {
            const start = new Date(n.startedAt).getTime() - t0
            const dur = n.durationMs ?? (n.endedAt ? new Date(n.endedAt).getTime() - new Date(n.startedAt).getTime() : t1 - new Date(n.startedAt).getTime())
            const left = (start / total) * 100
            const width = Math.max(0.6, (dur / total) * 100)
            const isSel = n.spanId === selected?.spanId
            const flagged = n.findings.length > 0
            const k = kindClass(n.kind)
            return (
              <div
                key={n.spanId}
                role="treeitem"
                aria-selected={isSel}
                aria-expanded={n.children.length ? !collapsed.has(n.spanId) : undefined}
                onClick={() => select(n.spanId)}
                className={clsx(
                  'grid grid-cols-[minmax(0,1fr)_minmax(120px,42%)] items-center gap-2 px-3 h-8 cursor-pointer border-l-2',
                  isSel ? 'bg-sunk border-l-ink' : 'border-l-transparent hover:bg-sunk/60',
                )}
              >
                <div className="flex items-center min-w-0 text-sm" style={{ paddingLeft: n.depth * 14 }}>
                  {n.children.length ? (
                    <button
                      type="button"
                      aria-label={collapsed.has(n.spanId) ? 'Expand' : 'Collapse'}
                      className="w-4 h-4 -ml-1 mr-1 text-faint hover:text-ink text-[10px] shrink-0"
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
                    <span className="w-4 mr-1 shrink-0" />
                  )}
                  <span className={clsx('h-2 w-2 rounded-sm mr-2 shrink-0', k.bg)} title={KIND_LABEL[n.kind]} />
                  <span className={clsx('truncate', n.status === 'error' && 'text-err')}>{n.name}</span>
                  {flagged && <span className="ml-1.5 h-1.5 w-1.5 rounded-full bg-signal shrink-0" title="Problem detected" />}
                </div>
                <div className="relative h-3.5">
                  <div
                    className={clsx('absolute top-0 h-full rounded-sm', n.status === 'error' ? 'bg-err' : flagged ? 'bg-signal' : k.bg, !n.endedAt && 'opacity-50')}
                    style={{ left: `${Math.min(left, 99.4)}%`, width: `${Math.min(width, 100 - Math.min(left, 99.4))}%` }}
                  />
                  <span
                    className="absolute top-1/2 -translate-y-1/2 text-2xs num text-muted whitespace-nowrap"
                    style={left + width > 70 ? { right: `${100 - left + 1}%` } : { left: `calc(${left + width}% + 4px)` }}
                  >
                    {fmtDuration(dur)}
                  </span>
                </div>
              </div>
            )
          })}
        </div>
        <p className="border-t border-line px-3 py-1.5 text-2xs text-faint">Use ↑ ↓ to move between steps, ← → to fold.</p>
      </div>

      {selected && <SpanDetail span={selected} />}
    </div>
  )
}

function SpanDetail({ span }: { span: Node }) {
  const [tab, setTab] = useState<'io' | 'attrs'>('io')
  const facts: [string, string][] = [
    ['Duration', fmtDuration(span.durationMs)],
    ...(span.model ? ([['Model', span.model]] as [string, string][]) : []),
    ...(span.inputTokens != null || span.outputTokens != null ? ([['Tokens', `${fmtNumber(span.inputTokens ?? 0)} in · ${fmtNumber(span.outputTokens ?? 0)} out`]] as [string, string][]) : []),
    ...(span.costUsd != null ? ([['Cost', fmtCost(span.costUsd)]] as [string, string][]) : []),
    ...(span.attributes?.finish_reason ? ([['Finish reason', String(span.attributes.finish_reason)]] as [string, string][]) : []),
  ]
  return (
    <div className="panel lg:sticky lg:top-4 min-w-0">
      <div className="px-4 pt-3.5 pb-3 border-b border-line">
        <div className="flex items-center gap-2 text-2xs">
          <span className={clsx('font-medium', kindClass(span.kind).text)}>{KIND_LABEL[span.kind]}</span>
          {span.status === 'error' && <span className="text-err font-medium">Failed</span>}
          {!span.endedAt && <span className="text-k-agent">Still running</span>}
        </div>
        <h2 className="font-semibold mt-0.5 break-words">{span.name}</h2>
        <dl className="mt-2.5 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 text-xs">
          {facts.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-faint">{k}</dt>
              <dd className="num truncate" title={v}>
                {v}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      {(span.status === 'error' || span.findings.length > 0) && (
        <div className="px-4 py-3 border-b border-line space-y-2.5">
          {span.status === 'error' && span.statusMessage && (
            <div className="rounded border border-err/30 bg-err/5 px-3 py-2">
              <div className="text-2xs font-medium text-err">Error</div>
              <pre className="mt-0.5 whitespace-pre-wrap break-words font-mono text-xs">{span.statusMessage}</pre>
            </div>
          )}
          {span.findings
            .filter((f) => f.type !== 'exception')
            .map((f) => (
              <a key={f.issueId} href={`../issues/${f.issueId}`} className="block rounded border border-signal/40 bg-signal/10 px-3 py-2 hover:bg-signal/15">
                <div className="flex items-center gap-2">
                  <IssueTypeTag type={f.type} />
                  <span className="text-sm font-medium">{f.title}</span>
                </div>
                {f.message && <p className="text-xs text-muted mt-1">{f.message}</p>}
              </a>
            ))}
        </div>
      )}

      <div className="flex gap-1 px-4 pt-2 border-b border-line">
        {(['io', 'attrs'] as const).map((t) => (
          <button key={t} type="button" onClick={() => setTab(t)} className={clsx('px-2 h-8 text-sm -mb-px border-b-2', tab === t ? 'border-ink font-medium' : 'border-transparent text-muted hover:text-ink')}>
            {t === 'io' ? 'Input & output' : 'Attributes'}
          </button>
        ))}
      </div>
      <div className="p-4 space-y-4 max-h-[60vh] overflow-y-auto">
        {tab === 'io' ? (
          <>
            <section>
              <h3 className="text-xs font-medium text-muted mb-1.5">Input</h3>
              <Payload value={span.input} />
            </section>
            <section>
              <h3 className="text-xs font-medium text-muted mb-1.5">Output</h3>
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
