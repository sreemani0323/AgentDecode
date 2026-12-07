import clsx from 'clsx'
import Link from 'next/link'
import { Empty, ExportLinks, PageHeader, StatusDot } from '@/components/ui'
import { requireProject } from '@/lib/auth'
import { fmtCost, fmtDuration, fmtNumber, fmtRelative, preview } from '@/lib/format'
import { listTraces, type TraceFilters } from '@/lib/queries'

export const metadata = { title: 'Runs' }

const STATUSES: { id: TraceFilters['status'] | undefined; label: string }[] = [
  { id: undefined, label: 'All' },
  { id: 'flagged', label: 'With problems' },
  { id: 'error', label: 'Failed' },
  { id: 'ok', label: 'Completed' },
  { id: 'running', label: 'Running' },
]

/** The page's filters, passed on so a download holds exactly what is on screen. */
function exportQuery(sp: SP) {
  const p = new URLSearchParams()
  for (const k of ['status', 'q', 'session', 'user', 'issue', 'tool', 'failed', 'model', 'release'] as const) if (sp[k]) p.set(k, sp[k]!)
  const s = p.toString()
  return s ? `&${s}` : ''
}

type SP = { status?: string; q?: string; session?: string; user?: string; issue?: string; tool?: string; failed?: string; model?: string; release?: string; cursor?: string }

/*
 * The runs list is scanned, not read: name and outcome on the left where the eye starts,
 * numbers right-aligned in tabular figures so they compare down the column.
 */
export default async function RunsPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<SP> }) {
  const { projectId } = await params
  const sp = await searchParams
  await requireProject(projectId)
  const status = STATUSES.find((s) => s.id === sp.status)?.id
  const filters: TraceFilters = { status, q: sp.q?.trim() || undefined, session: sp.session, user: sp.user, issue: sp.issue, tool: sp.tool, toolFailed: sp.failed === '1', model: sp.model, release: sp.release, cursor: sp.cursor }
  const { rows, nextCursor } = await listTraces(projectId, filters)

  const href = (patch: Partial<SP>) => {
    const p = new URLSearchParams()
    const merged = { status: sp.status, q: sp.q, session: sp.session, user: sp.user, issue: sp.issue, tool: sp.tool, failed: sp.failed, model: sp.model, release: sp.release, ...patch }
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v)
    const s = p.toString()
    return `/app/${projectId}/traces${s ? `?${s}` : ''}`
  }
  const scoped = filters.session
    ? `conversation ${filters.session}`
    : filters.user
      ? `user ${filters.user}`
      : filters.issue
        ? 'runs with this issue'
        : filters.tool
          ? filters.toolFailed
            ? `runs where ${filters.tool} failed`
            : `runs that called ${filters.tool}`
          : filters.model
            ? `runs that used ${filters.model}`
            : filters.release
              ? `release ${filters.release}`
              : null
  const filtered = Boolean(filters.q || status || scoped)

  return (
    <>
      <PageHeader
        title="Runs"
        description="Every run of your agent, newest first. Open one to see each step it took and where it went wrong."
        actions={<ExportLinks base={`/api/app/projects/${projectId}/export?type=runs${exportQuery(sp)}`} label={filtered ? 'these runs' : 'runs'} />}
      />

      <div className="flex flex-wrap items-center gap-3 mb-4">
        <nav aria-label="Filter by outcome" className="flex flex-wrap rounded-md border border-line-strong bg-panel p-0.5">
          {STATUSES.map((s) => (
            <Link
              key={s.label}
              href={href({ status: s.id, cursor: undefined })}
              aria-current={status === s.id ? 'page' : undefined}
              className={clsx('px-3 h-8 flex items-center text-[13px] rounded', status === s.id ? 'bg-ink text-panel font-semibold' : 'text-muted hover:text-ink')}
            >
              {s.label}
            </Link>
          ))}
        </nav>
        <form role="search" className="flex-1 min-w-[240px] max-w-md" action={`/app/${projectId}/traces`}>
          {sp.status && <input type="hidden" name="status" value={sp.status} />}
          <label htmlFor="q" className="sr-only">Search runs</label>
          <input id="q" name="q" type="search" defaultValue={sp.q} className="input" placeholder="Search by name, trace id, session or user" />
        </form>
        {scoped && (
          <Link href={href({ session: undefined, user: undefined, issue: undefined, tool: undefined, failed: undefined, model: undefined, release: undefined })} className="btn btn-secondary btn-sm">
            Showing {scoped}. Clear
          </Link>
        )}
      </div>

      {rows.length === 0 ? (
        <Empty
          title={filtered ? 'No runs match these filters' : 'No runs yet'}
          action={!filtered && <Link className="btn btn-primary" href={`/app/${projectId}`}>Connect your agent</Link>}
        >
          {filtered ? 'Try another filter, or clear the search.' : 'Runs appear here a second or two after your agent sends them.'}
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
                    <Link href={`/app/${projectId}/traces/${t.id}`} className="font-semibold after:absolute after:inset-0">
                      {t.name || 'Untitled run'}
                    </Link>
                    <p className="text-[13px] text-muted truncate">{preview(t.input, 100) || 'No input recorded'}</p>
                    {t.release && <p className="text-[12px] text-muted">Release <span className="font-mono">{t.release}</span></p>}
                    <p className="text-[13px] text-muted sm:hidden">Started {fmtRelative(t.startedAt)}</p>
                  </td>
                  <td className="whitespace-nowrap">
                    <StatusDot status={t.status} flagged={t.issueCount > 0} />
                    {t.issueCount > 1 && <span className="block text-[13px] text-muted">{t.issueCount} problems</span>}
                  </td>
                  <td className="num text-right hidden sm:table-cell">{t.spanCount}</td>
                  <td className="num text-right">{fmtDuration(t.durationMs)}</td>
                  <td className="num text-right hidden md:table-cell">{fmtNumber(t.inputTokens + t.outputTokens)}</td>
                  <td className="num text-right hidden sm:table-cell">{fmtCost(t.costUsd)}</td>
                  <td className="text-right text-[13px] text-muted whitespace-nowrap hidden sm:table-cell" title={t.startedAt.toISOString()}>{fmtRelative(t.startedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(sp.cursor || nextCursor) && (
        <nav aria-label="Pages" className="flex justify-between mt-4">
          {sp.cursor ? <Link className="btn btn-secondary" href={href({ cursor: undefined })}>Back to newest</Link> : <span />}
          {nextCursor && <Link className="btn btn-secondary" href={`${href({})}${href({}).includes('?') ? '&' : '?'}cursor=${nextCursor}`}>Older runs</Link>}
        </nav>
      )}
    </>
  )
}
