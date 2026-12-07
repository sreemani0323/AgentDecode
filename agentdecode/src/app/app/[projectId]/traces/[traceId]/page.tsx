import clsx from 'clsx'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { CopyButton } from '@/components/client'
import { Payload } from '@/components/payload'
import { TraceView } from '@/components/trace-view'
import { Facts, IssueTypeTag, StatusDot } from '@/components/ui'
import { requireProject } from '@/lib/auth'
import { fmtCost, fmtDateTime, fmtDuration, fmtNumber } from '@/lib/format'
import { getTrace, sessionNeighbors } from '@/lib/queries'

export const metadata = { title: 'Run' }

/*
 * Read top to bottom the way you debug: what happened (status + problems found), what went in and
 * came out, then the step-by-step recording with the first problem step already selected.
 */
export default async function RunPage({ params }: { params: Promise<{ projectId: string; traceId: string }> }) {
  const { projectId, traceId } = await params
  await requireProject(projectId)
  const data = await getTrace(projectId, traceId)
  if (!data) notFound()
  const { trace, spans, issues, scores } = data
  const session = trace.sessionId ? await sessionNeighbors(projectId, trace.sessionId) : []

  const uniqueIssues = [...new Map(issues.map((i) => [i.id, i])).values()]
  const facts: { label: string; value: React.ReactNode; title?: string }[] = [
    { label: 'Started', value: fmtDateTime(trace.startedAt) },
    { label: 'Took', value: fmtDuration(trace.durationMs) },
    { label: 'Steps', value: `${trace.spanCount}, of which ${trace.llmCalls} model ${trace.llmCalls === 1 ? 'call' : 'calls'}` },
    { label: 'Tokens in', value: fmtNumber(trace.inputTokens) },
    { label: 'Tokens out', value: fmtNumber(trace.outputTokens) },
    { label: 'Cost', value: fmtCost(trace.costUsd) },
  ]
  if (trace.release)
    facts.push({ label: 'Release', value: <Link className="link font-mono" href={`/app/${projectId}/traces?release=${encodeURIComponent(trace.release)}`}>{trace.release}</Link> })
  if (trace.userId)
    facts.push({ label: 'User', value: <Link className="link" href={`/app/${projectId}/traces?user=${encodeURIComponent(trace.userId)}`}>{trace.userId}</Link> })
  for (const s of scores)
    facts.push({
      label: s.name === 'task_success' ? 'Quality score' : s.name,
      title: s.comment ?? undefined,
      value: <span className={clsx(s.source === 'llm_judge' && s.value < 0.5 && 'text-signal-ink font-semibold')}>{Number(s.value.toFixed(2))}{s.source === 'llm_judge' ? ' from the judge model' : ''}</span>,
    })

  return (
    <>
      <nav className="text-[14px] text-muted mb-3 flex items-center gap-2" aria-label="Breadcrumb">
        <Link href={`/app/${projectId}/traces`} className="hover:text-ink underline decoration-line underline-offset-2">Runs</Link>
        <span aria-hidden="true">/</span>
        <span className="font-mono text-[13px]" title="Trace id">{trace.traceId.slice(0, 16)}</span>
        <CopyButton value={trace.traceId} label="Copy id" className="btn-ghost btn-sm h-7" />
      </nav>

      <header className="mb-5">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[25px] leading-tight font-bold">{trace.name || 'Untitled run'}</h1>
          <StatusDot status={trace.status} flagged={trace.issueCount > 0} />
          {trace.tags.map((t) => (
            <span key={t} className="text-[12px] rounded border border-line px-1.5 h-[22px] inline-flex items-center text-muted">{t}</span>
          ))}
        </div>
        <Facts items={facts} className="mt-4" />
      </header>

      {uniqueIssues.length > 0 && (
        <section aria-labelledby="found-h" className="mb-5 panel border-l-[3px] border-l-signal">
          <h2 id="found-h" className="px-5 pt-4 pb-2 font-bold">
            {uniqueIssues.length === 1 ? 'AgentDecode found a problem in this run' : `AgentDecode found ${uniqueIssues.length} problems in this run`}
          </h2>
          <ul className="divide-y divide-line border-t border-line">
            {uniqueIssues.map((i) => (
              <li key={i.id}>
                <Link href={`/app/${projectId}/issues/${i.id}`} className="flex flex-wrap items-center gap-2 px-5 py-3 hover:bg-sunk/60">
                  <IssueTypeTag type={i.type} />
                  <span className="font-semibold">{i.title}</span>
                  {i.status !== 'open' && <span className="text-[13px] text-muted">Marked {i.status}</span>}
                  <span className="ml-auto text-[13px] text-muted">See every run with this issue</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid gap-5 md:grid-cols-2 mb-5">
        <section className="panel p-5 min-w-0">
          <h2 className="text-[13px] font-semibold text-muted mb-2">What the run was asked</h2>
          <div className="max-h-56 overflow-y-auto"><Payload value={trace.input} /></div>
        </section>
        <section className="panel p-5 min-w-0">
          <h2 className="text-[13px] font-semibold text-muted mb-2">What it answered</h2>
          <div className="max-h-56 overflow-y-auto"><Payload value={trace.output} /></div>
        </section>
      </div>

      <h2 className="text-[17px] font-bold mb-3">Step by step</h2>
      <TraceView
        traceStart={trace.startedAt.toISOString()}
        traceEnd={trace.endedAt?.toISOString() ?? null}
        spans={spans.map((s) => ({ ...s, startedAt: s.startedAt.toISOString(), endedAt: s.endedAt?.toISOString() ?? null }))}
        findings={issues.map((i) => ({ issueId: i.id, type: i.type, title: i.title, spanId: i.spanId, message: i.message }))}
      />

      {session.length > 1 && (
        <section className="mt-8" aria-labelledby="conv-h">
          <h2 id="conv-h" className="text-[17px] font-bold">Other runs in this conversation</h2>
          <p className="text-[13px] text-muted mb-3">Conversation id <span className="font-mono">{trace.sessionId}</span></p>
          <ol className="panel divide-y divide-line">
            {session.map((s, i) => (
              <li key={s.id}>
                <Link
                  href={`/app/${projectId}/traces/${s.id}`}
                  aria-current={s.id === trace.id ? 'page' : undefined}
                  className={clsx('grid grid-cols-[2rem_minmax(0,1fr)_auto_auto] items-center gap-3 px-5 py-2.5 hover:bg-sunk/60', s.id === trace.id && 'bg-sunk font-semibold')}
                >
                  <span className="num text-muted">{i + 1}</span>
                  <span className="truncate">{s.name}{s.id === trace.id && <span className="sr-only"> (this run)</span>}</span>
                  <StatusDot status={s.status} flagged={s.issueCount > 0} />
                  <span className="text-[13px] text-muted num hidden sm:inline">{fmtDateTime(s.startedAt)}</span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  )
}
