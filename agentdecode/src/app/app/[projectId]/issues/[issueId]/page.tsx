import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionButton } from '@/components/client'
import { IssueTypeTag, StatusDot } from '@/components/ui'
import { aiEnabled } from '@/lib/ai'
import { requireProject } from '@/lib/auth'
import { fmtDateTime, fmtDuration, fmtRelative } from '@/lib/format'
import { getIssue } from '@/lib/queries'
import { runDiagnosis, setIssueStatus } from '../../../actions'

export const metadata = { title: 'Issue' }

/** Built-in guidance per failure type, shown alongside (or instead of) the AI diagnosis. */
const PLAYBOOK: Record<string, string[]> = {
  tool_loop: [
    'Check what the tool returned on each call: the agent often repeats a call when the result is an error it cannot interpret.',
    'Return actionable errors from tools ("order ids are 8 digits, e.g. 00048213") instead of bare codes.',
    'Cap iterations and give the agent a way out ("if the tool fails twice, ask the user").',
  ],
  empty_output: [
    'Check the finish reason and any provider content filter flags on the call.',
    'Reasoning models can spend max_tokens before emitting text: raise the limit or lower reasoning effort.',
    'Look for stop sequences that match the start of a normal answer.',
  ],
  truncated: ['Raise max_tokens for this step, or ask for a shorter format.', 'For structured output, stream and validate, or split the task across calls.'],
  slow_llm: ['Compare the prompt size of slow and fast calls: long contexts dominate latency.', 'Consider a smaller model for this step, or stream the response.'],
  cost_spike: ['Find the step with the most tokens in the trace: usually an oversized context or a loop.', 'Trim retrieved documents and conversation history, or cache repeated prompts.'],
  runaway: ['Add a hard step budget to the agent loop.', 'Look for a cycle between two tools in the trace.'],
  exception: ['Open the most recent run and read the failing step’s input: the cause is usually there.', 'If it is a provider error (429, 5xx), add retries with backoff and a fallback model.'],
  low_score: ['Read the judge’s reason on recent runs and compare with a high-scoring run of the same kind.'],
}

export default async function IssuePage({ params }: { params: Promise<{ projectId: string; issueId: string }> }) {
  const { projectId, issueId } = await params
  await requireProject(projectId)
  const data = await getIssue(projectId, issueId)
  if (!data) notFound()
  const { issue, recent, affectedUsers } = data
  const dx = issue.diagnosis

  return (
    <>
      <nav className="text-xs text-muted mb-3" aria-label="Breadcrumb">
        <Link href={`/app/${projectId}/issues`} className="hover:text-ink">Issues</Link>
      </nav>
      <header className="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div className="min-w-0 max-w-3xl">
          <div className="flex items-center gap-2 mb-1.5">
            <IssueTypeTag type={issue.type} />
            <span className="text-xs text-muted capitalize">{issue.status}</span>
          </div>
          <h1 className="text-xl font-semibold tracking-tight break-words">{issue.title}</h1>
          <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <div><dt className="text-2xs text-faint">Runs affected</dt><dd className="num">{issue.occurrences}</dd></div>
            {affectedUsers > 0 && <div><dt className="text-2xs text-faint">Users affected</dt><dd className="num">{affectedUsers}</dd></div>}
            <div><dt className="text-2xs text-faint">First seen</dt><dd>{fmtRelative(issue.firstSeenAt)}</dd></div>
            <div><dt className="text-2xs text-faint">Last seen</dt><dd>{fmtRelative(issue.lastSeenAt)}</dd></div>
          </dl>
        </div>
        <div className="flex flex-wrap gap-2">
          {issue.status !== 'resolved' && (
            <ActionButton action={setIssueStatus.bind(null, projectId, issueId, 'resolved')} className="btn-primary" pendingText="Saving…">
              Resolve
            </ActionButton>
          )}
          {issue.status === 'open' && (
            <ActionButton action={setIssueStatus.bind(null, projectId, issueId, 'ignored')} pendingText="Saving…">
              Ignore
            </ActionButton>
          )}
          {issue.status !== 'open' && (
            <ActionButton action={setIssueStatus.bind(null, projectId, issueId, 'open')} pendingText="Saving…">
              Reopen
            </ActionButton>
          )}
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start">
        <section className="panel p-5">
          <h2 className="text-sm font-medium">What happened</h2>
          <pre className="mt-2 whitespace-pre-wrap break-words text-sm font-sans text-ink/90">{issue.detail}</pre>

          <div className="mt-5 border-t border-line pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-medium">Root cause</h2>
              {aiEnabled() && (
                <ActionButton action={runDiagnosis.bind(null, projectId, issueId)} pendingText="Reading the latest run…" className={dx ? 'btn-ghost' : 'btn-secondary'}>
                  {dx ? 'Diagnose again' : 'Diagnose with AI'}
                </ActionButton>
              )}
            </div>
            {dx ? (
              <div className="mt-3 space-y-3 text-sm">
                <p className="font-medium">{dx.summary}</p>
                <div>
                  <h3 className="text-xs text-muted mb-1">Why</h3>
                  <p className="whitespace-pre-wrap">{dx.rootCause}</p>
                </div>
                <div>
                  <h3 className="text-xs text-muted mb-1">Fix</h3>
                  <p className="whitespace-pre-wrap">{dx.fix}</p>
                </div>
                <p className="text-2xs text-faint">From the most recent run, by {dx.model}, {fmtRelative(dx.generatedAt)}. Check it against the trace before acting on it.</p>
              </div>
            ) : (
              <p className="text-sm text-muted mt-2">
                {aiEnabled()
                  ? 'AI diagnosis reads the most recent failing run step by step and proposes a cause and fix.'
                  : 'AI diagnosis is off on this server. Set ANTHROPIC_API_KEY or OPENAI_API_KEY to turn it on.'}
              </p>
            )}
          </div>

          {PLAYBOOK[issue.type] && (
            <div className="mt-5 border-t border-line pt-4">
              <h2 className="text-sm font-medium">Where to look</h2>
              <ul className="mt-2 space-y-1.5 text-sm text-ink/90 list-disc pl-5">
                {PLAYBOOK[issue.type].map((p) => <li key={p}>{p}</li>)}
              </ul>
            </div>
          )}
        </section>

        <section className="panel overflow-hidden">
          <div className="flex items-baseline justify-between px-4 pt-4 pb-2">
            <h2 className="text-sm font-medium">Recent runs</h2>
            <Link href={`/app/${projectId}/traces?issue=${issueId}`} className="text-xs text-muted hover:text-ink">All runs</Link>
          </div>
          {recent.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-muted">No runs recorded. They may have expired under the retention policy.</p>
          ) : (
            <ul className="divide-y divide-line">
              {recent.map((r) => (
                <li key={`${r.tracePk}-${r.spanId}`}>
                  <Link href={`/app/${projectId}/traces/${r.tracePk}?span=${encodeURIComponent(r.spanId)}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-sunk/60">
                    <StatusDot status={r.status} flagged />
                    <span className="text-sm truncate min-w-0 flex-1">{r.name || 'Untitled run'}</span>
                    {r.userId && <span className="text-2xs text-faint font-mono truncate hidden xl:inline">{r.userId}</span>}
                    <span className="text-xs text-muted num whitespace-nowrap">{fmtDuration(r.durationMs)} · {fmtDateTime(r.startedAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  )
}
