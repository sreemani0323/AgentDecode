import clsx from 'clsx'
import Link from 'next/link'
import { Empty, PageHeader, StatusDot } from '@/components/ui'
import { requireProject } from '@/lib/auth'
import { fmtCost, fmtDuration, fmtNumber, fmtRelative, preview } from '@/lib/format'
import { listTraces, type TraceFilters } from '@/lib/queries'

export const metadata = { title: 'Traces' }

const STATUSES: { id: TraceFilters['status'] | undefined; label: string }[] = [
  { id: undefined, label: 'All' },
  { id: 'flagged', label: 'Flagged' },
  { id: 'error', label: 'Failed' },
  { id: 'ok', label: 'Succeeded' },
  { id: 'running', label: 'Running' },
]

type SP = { status?: string; q?: string; session?: string; user?: string; issue?: string; cursor?: string }

export default async function TracesPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<SP> }) {
  const { projectId } = await params
  const sp = await searchParams
  await requireProject(projectId)
  const status = STATUSES.find((s) => s.id === sp.status)?.id
  const filters: TraceFilters = { status, q: sp.q?.trim() || undefined, session: sp.session, user: sp.user, issue: sp.issue, cursor: sp.cursor }
  const { rows, nextCursor } = await listTraces(projectId, filters)

  const href = (patch: Partial<SP>) => {
    const p = new URLSearchParams()
    const merged = { status: sp.status, q: sp.q, session: sp.session, user: sp.user, issue: sp.issue, ...patch }
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v)
    const s = p.toString()
    return `/app/${projectId}/traces${s ? `?${s}` : ''}`
  }
  const scoped = filters.session ? `session ${filters.session}` : filters.user ? `user ${filters.user}` : filters.issue ? 'this issue' : null

  return (
    <>
      <PageHeader title="Traces" description="Every run of your agent, newest first. Open one to see each step it took." />

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <nav aria-label="Filter by outcome" className="flex flex-wrap rounded border border-line bg-panel p-0.5">
          {STATUSES.map((s) => (
            <Link key={s.label} href={href({ status: s.id, cursor: undefined })} aria-current={status === s.id ? 'page' : undefined} className={clsx('px-2.5 h-7 flex items-center text-xs rounded-sm', status === s.id ? 'bg-ink text-panel' : 'text-muted hover:text-ink')}>
              {s.label}
            </Link>
          ))}
        </nav>
        <form className="flex-1 min-w-[220px] max-w-md" action={`/app/${projectId}/traces`}>
          {sp.status && <input type="hidden" name="status" value={sp.status} />}
          <label htmlFor="q" className="sr-only">Search traces</label>
          <input id="q" name="q" defaultValue={sp.q} className="input h-8" placeholder="Search by name, trace, session or user id" />
        </form>
        {scoped && (
          <Link href={href({ session: undefined, user: undefined, issue: undefined })} className="text-xs rounded border border-line bg-panel px-2 h-7 flex items-center gap-1.5 hover:bg-sunk">
            Showing {scoped} <span aria-hidden>×</span><span className="sr-only">Clear filter</span>
          </Link>
        )}
      </div>

      {rows.length === 0 ? (
        <Empty title={filters.q || status || scoped ? 'No traces match these filters' : 'No traces yet'}>
          {filters.q || status || scoped ? 'Try a different filter or search.' : <>Send your first trace using the snippet on the <Link className="underline" href={`/app/${projectId}`}>overview page</Link>.</>}
        </Empty>
      ) : (
        <div className="panel overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Run</th>
                <th>Outcome</th>
                <th className="text-right hidden sm:table-cell">Steps</th>
                <th className="text-right">Time</th>
                <th className="text-right hidden md:table-cell">Tokens</th>
                <th className="text-right hidden sm:table-cell">Cost</th>
                <th className="text-right hidden sm:table-cell">Started</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id} className="hover:bg-sunk/60 relative">
                  <td className="max-w-[420px]">
                    <Link href={`/app/${projectId}/traces/${t.id}`} className="after:absolute after:inset-0 focus-visible:outline-none">
                      <span className="font-medium">{t.name || 'Untitled run'}</span>
                    </Link>
                    <p className="text-xs text-muted truncate">{preview(t.input, 100) || <span className="text-faint">no input</span>}</p>
                    <p className="text-2xs text-faint sm:hidden">{fmtRelative(t.startedAt)} · {t.spanCount} steps</p>
                  </td>
                  <td className="whitespace-nowrap">
                    <StatusDot status={t.status} flagged={t.issueCount > 0} />
                    {t.issueCount > 0 && <span className="ml-1.5 text-2xs text-signal-ink">{t.issueCount} {t.issueCount === 1 ? 'problem' : 'problems'}</span>}
                  </td>
                  <td className="num text-right hidden sm:table-cell">{t.spanCount}</td>
                  <td className="num text-right">{fmtDuration(t.durationMs)}</td>
                  <td className="num text-right hidden md:table-cell">{fmtNumber(t.inputTokens + t.outputTokens)}</td>
                  <td className="num text-right hidden sm:table-cell">{fmtCost(t.costUsd)}</td>
                  <td className="text-right text-xs text-muted whitespace-nowrap hidden sm:table-cell" title={t.startedAt.toISOString()}>{fmtRelative(t.startedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex justify-between mt-3 text-sm">
        {sp.cursor ? <Link className="btn-secondary" href={href({ cursor: undefined })}>Newest</Link> : <span />}
        {nextCursor && <Link className="btn-secondary" href={`${href({})}${href({}).includes('?') ? '&' : '?'}cursor=${nextCursor}`}>Older</Link>}
      </div>
    </>
  )
}
