import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionButton } from '@/components/client'
import { Facts, IssueTypeTag, StatusDot } from '@/components/ui'
import { aiEnabled } from '@/lib/ai'
import { requireProject } from '@/lib/auth'
import { fmtDateTime, fmtDuration, fmtRelative } from '@/lib/format'
import { getIssue, issueFirstRelease } from '@/lib/queries'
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
  false_success: [
    'Open a recent run and compare what the failed tool returned with what the agent told the user.',
    'Make tool failures unmistakable: raise an exception, or return {"ok": false, "error": "<what went wrong and what to do>"}.',
    'Tell the agent in its instructions to say plainly when an action failed, and never confirm an action whose tool call failed.',
  ],
  low_score: ['Read the judge’s reason on recent runs and compare with a high-scoring run of the same kind.'],
}

const STATUS_TEXT = { open: 'Open', resolved: 'Resolved', ignored: 'Ignored' } as const

/*
 * One primary action: Resolve. Resolving and ignoring are reversible, so they act at once and
 * offer Undo in the toast instead of asking "are you sure?" (DESIGN.md: timing and feedback).
 */
export default async function IssuePage({ params }: { params: Promise<{ projectId: string; issueId: string }> }) {
  const { projectId, issueId } = await params
  await requireProject(projectId)
  const data = await getIssue(projectId, issueId)
  if (!data) notFound()
  const { issue, recent, affectedUsers } = data
  const firstRelease = await issueFirstRelease(projectId, issueId)
  const dx = issue.diagnosis
  const undo = setIssueStatus.bind(null, projectId, issueId, issue.status)

  return (
    <>
      <nav className="text-[14px] text-muted mb-3" aria-label="Breadcrumb">
        <Link href={`/app/${projectId}/issues`} className="hover:text-ink underline decoration-line underline-offset-2">Issues</Link>
      </nav>
      <header className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div className="min-w-0 max-w-3xl">
          <div className="flex items-center gap-2 mb-2">
            <IssueTypeTag type={issue.type} />
            <span className={issue.status === 'resolved' ? 'text-[13px] font-semibold text-ok' : 'text-[13px] text-muted'}>{STATUS_TEXT[issue.status]}</span>
          </div>
          <h1 className="text-[25px] leading-tight font-bold break-words">{issue.title}</h1>
          <Facts
            className="mt-4"
            items={[
              { label: 'Runs hit', value: issue.occurrences.toLocaleString() },
              ...(affectedUsers > 0 ? [{ label: 'Users affected', value: affectedUsers.toLocaleString() }] : []),
              { label: 'First seen', value: fmtRelative(issue.firstSeenAt), title: fmtDateTime(issue.firstSeenAt) },
              { label: 'Last seen', value: fmtRelative(issue.lastSeenAt), title: fmtDateTime(issue.lastSeenAt) },
              ...(firstRelease
                ? [{ label: 'First seen in release', value: <Link className="link font-mono" href={`/app/${projectId}/releases?head=${encodeURIComponent(firstRelease)}#compare`}>{firstRelease}</Link> }]
                : []),
            ]}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {issue.status !== 'resolved' && (
            <ActionButton action={setIssueStatus.bind(null, projectId, issueId, 'resolved')} undo={undo} className="btn-primary" pendingText="Resolving…">
              Resolve
            </ActionButton>
          )}
          {issue.status === 'open' && (
            <ActionButton action={setIssueStatus.bind(null, projectId, issueId, 'ignored')} undo={undo} pendingText="Ignoring…">
              Ignore
            </ActionButton>
          )}
          {issue.status !== 'open' && (
            <ActionButton action={setIssueStatus.bind(null, projectId, issueId, 'open')} undo={undo} pendingText="Reopening…">
              Reopen
            </ActionButton>
          )}
        </div>
      </header>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start">
        <section className="panel p-5">
          <h2 className="font-bold">What happened</h2>
          <pre className="mt-2 whitespace-pre-wrap break-words font-sans max-w-measure">{issue.detail}</pre>

          <div className="mt-6 border-t border-line pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold">Likely cause</h2>
              {aiEnabled() && (
                <ActionButton action={runDiagnosis.bind(null, projectId, issueId)} pendingText="Reading the latest run…" className={dx ? 'btn-ghost btn-sm' : 'btn-secondary btn-sm'}>
                  {dx ? 'Diagnose again' : 'Diagnose with AI'}
                </ActionButton>
              )}
            </div>
            {dx ? (
              <div className="mt-3 space-y-4 max-w-measure">
                <p className="font-semibold">{dx.summary}</p>
                <div>
                  <h3 className="text-[13px] font-semibold text-muted mb-1">Why</h3>
                  <p className="whitespace-pre-wrap">{dx.rootCause}</p>
                </div>
                <div>
                  <h3 className="text-[13px] font-semibold text-muted mb-1">Suggested fix</h3>
                  <p className="whitespace-pre-wrap">{dx.fix}</p>
                </div>
                <p className="text-[13px] text-muted">
                  Written by {dx.model} from the most recent run, {fmtRelative(dx.generatedAt)}. It can be wrong: check it against the run before acting on it.
                </p>
              </div>
            ) : (
              <p className="text-muted mt-2 max-w-measure">
                {aiEnabled()
                  ? 'AI diagnosis reads the most recent failing run step by step and suggests a cause and a fix. The run is sent to the AI provider configured on this server.'
                  : 'AI diagnosis is off on this server. To turn it on, set ANTHROPIC_API_KEY or OPENAI_API_KEY. Until then, the checklist below covers the usual causes.'}
              </p>
            )}
          </div>

          {PLAYBOOK[issue.type] && (
            <div className="mt-6 border-t border-line pt-5">
              <h2 className="font-bold">Where to look first</h2>
              <ul className="mt-2 space-y-2 list-disc pl-5 max-w-measure marker:text-faint">
                {PLAYBOOK[issue.type].map((p) => <li key={p}>{p}</li>)}
              </ul>
            </div>
          )}
        </section>

        <section className="panel overflow-hidden" aria-labelledby="recent-h">
          <div className="flex items-baseline justify-between px-5 pt-5 pb-3">
            <h2 id="recent-h" className="font-bold">Recent runs with this issue</h2>
            <Link href={`/app/${projectId}/traces?issue=${issueId}`} className="text-[14px] text-muted hover:text-ink">All of them</Link>
          </div>
          {recent.length === 0 ? (
            <p className="px-5 pb-5 text-muted">No runs left to show. They were removed by this project&rsquo;s data retention setting.</p>
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {recent.map((r) => (
                <li key={`${r.tracePk}-${r.spanId}`}>
                  <Link href={`/app/${projectId}/traces/${r.tracePk}?span=${encodeURIComponent(r.spanId)}`} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-5 py-3 hover:bg-sunk/60">
                    <StatusDot status={r.status} flagged hideLabel />
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{r.name || 'Untitled run'}</span>
                      {r.userId && <span className="block text-[13px] text-muted truncate">User {r.userId}</span>}
                    </span>
                    <span className="text-right text-[13px] text-muted num whitespace-nowrap">
                      <span className="block">{fmtDateTime(r.startedAt)}</span>
                      took {fmtDuration(r.durationMs)}
                    </span>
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
