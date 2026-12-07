import clsx from 'clsx'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Payload } from '@/components/payload'
import { TraceView } from '@/components/trace-view'
import { IssueTypeTag, StatusDot } from '@/components/ui'
import { requireProject } from '@/lib/auth'
import { fmtCost, fmtDateTime, fmtDuration, fmtNumber } from '@/lib/format'
import { getTrace, sessionNeighbors } from '@/lib/queries'

export const metadata = { title: 'Trace' }

export default async function TracePage({ params }: { params: Promise<{ projectId: string; traceId: string }> }) {
  const { projectId, traceId } = await params
  await requireProject(projectId)
  const data = await getTrace(projectId, traceId)
  if (!data) notFound()
  const { trace, spans, issues, scores } = data
  const session = trace.sessionId ? await sessionNeighbors(projectId, trace.sessionId) : []

  const uniqueIssues = [...new Map(issues.map((i) => [i.id, i])).values()]
  const facts: [string, React.ReactNode][] = [
    ['Started', fmtDateTime(trace.startedAt)],
    ['Duration', fmtDuration(trace.durationMs)],
    ['Steps', `${trace.spanCount} (${trace.llmCalls} LLM)`],
    ['Tokens', `${fmtNumber(trace.inputTokens)} in · ${fmtNumber(trace.outputTokens)} out`],
    ['Cost', fmtCost(trace.costUsd)],
  ]
  if (trace.userId) facts.push(['User', <Link key="u" className="underline decoration-line" href={`/app/${projectId}/traces?user=${encodeURIComponent(trace.userId)}`}>{trace.userId}</Link>])

  return (
    <>
      <nav className="text-xs text-muted mb-3" aria-label="Breadcrumb">
        <Link href={`/app/${projectId}/traces`} className="hover:text-ink">Traces</Link> <span aria-hidden>/</span> <span className="font-mono">{trace.traceId.slice(0, 16)}</span>
      </nav>

      <header className="mb-4">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold tracking-tight">{trace.name || 'Untitled run'}</h1>
          <StatusDot status={trace.status} flagged={trace.issueCount > 0} />
          {trace.tags.map((t) => (
            <span key={t} className="text-2xs rounded border border-line px-1.5 py-px text-muted">{t}</span>
          ))}
        </div>
        <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt className="text-2xs text-faint">{k}</dt>
              <dd className="num">{v}</dd>
            </div>
          ))}
          {scores.map((s) => (
            <div key={s.id} title={s.comment ?? undefined}>
              <dt className="text-2xs text-faint">{s.name === 'task_success' ? 'Judge score' : s.name}{s.source === 'llm_judge' ? '' : ` (${s.source})`}</dt>
              <dd className={clsx('num', s.source === 'llm_judge' && s.value < 0.5 && 'text-err')}>{Number(s.value.toFixed(2))}</dd>
            </div>
          ))}
        </dl>
      </header>

      {uniqueIssues.length > 0 && (
        <section aria-label="Detected problems" className="mb-4 rounded-lg border border-signal/40 bg-signal/10 divide-y divide-signal/20">
          {uniqueIssues.map((i) => (
            <Link key={i.id} href={`/app/${projectId}/issues/${i.id}`} className="flex flex-wrap items-center gap-2 px-4 py-2.5 hover:bg-signal/10">
              <IssueTypeTag type={i.type} />
              <span className="text-sm font-medium">{i.title}</span>
              {i.status !== 'open' && <span className="text-2xs text-muted">({i.status})</span>}
              <span className="ml-auto text-xs text-muted">Open issue</span>
            </Link>
          ))}
        </section>
      )}

      <div className="grid gap-4 md:grid-cols-2 mb-4">
        <section className="panel p-4 min-w-0">
          <h2 className="text-xs font-medium text-muted mb-1.5">Run input</h2>
          <div className="max-h-48 overflow-y-auto"><Payload value={trace.input} /></div>
        </section>
        <section className="panel p-4 min-w-0">
          <h2 className="text-xs font-medium text-muted mb-1.5">Run output</h2>
          <div className="max-h-48 overflow-y-auto"><Payload value={trace.output} /></div>
        </section>
      </div>

      <TraceView
        traceStart={trace.startedAt.toISOString()}
        traceEnd={trace.endedAt?.toISOString() ?? null}
        spans={spans.map((s) => ({ ...s, startedAt: s.startedAt.toISOString(), endedAt: s.endedAt?.toISOString() ?? null }))}
        findings={issues.map((i) => ({ issueId: i.id, type: i.type, title: i.title, spanId: i.spanId, message: i.message }))}
      />

      {session.length > 1 && (
        <section className="mt-6">
          <h2 className="text-sm font-medium mb-2">
            Conversation <span className="font-mono text-xs text-muted">{trace.sessionId}</span>
          </h2>
          <ol className="panel divide-y divide-line">
            {session.map((s, i) => (
              <li key={s.id}>
                <Link href={`/app/${projectId}/traces/${s.id}`} aria-current={s.id === trace.id ? 'page' : undefined} className={clsx('flex items-center gap-3 px-4 py-2 text-sm hover:bg-sunk/60', s.id === trace.id && 'bg-sunk font-medium')}>
                  <span className="num text-faint w-6">{i + 1}</span>
                  <span className="truncate">{s.name}</span>
                  <span className="ml-auto"><StatusDot status={s.status} flagged={s.issueCount > 0} /></span>
                  <span className="text-xs text-muted num">{fmtDateTime(s.startedAt)}</span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  )
}
