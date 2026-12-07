import clsx from 'clsx'
import Link from 'next/link'
import type { IssueStatus } from '@/db/schema'
import { Sparkline } from '@/components/charts'
import { Empty, ExportLinks, IssueTypeTag, PageHeader } from '@/components/ui'
import { requireProject } from '@/lib/auth'
import { fmtRelative } from '@/lib/format'
import { listIssues } from '@/lib/queries'

export const metadata = { title: 'Issues' }

const TABS: { id: IssueStatus; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'ignored', label: 'Ignored' },
]

export default async function IssuesPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ status?: string }> }) {
  const { projectId } = await params
  const { status: s } = await searchParams
  await requireProject(projectId)
  const status = (TABS.find((t) => t.id === s)?.id ?? 'open') as IssueStatus
  const { rows, counts } = await listIssues(projectId, status)

  return (
    <>
      <PageHeader
        title="Issues"
        description="Problems AgentDecode found in your runs, grouped so the same cause appears once however many runs it hit. Resolve an issue when you ship a fix: it reopens by itself if it happens again."
        actions={<ExportLinks base={`/api/app/projects/${projectId}/export?type=issues&status=${s ?? 'open'}`} label="issues" />}
      />
      <nav aria-label="Issue status" className="flex gap-1 border-b border-line mb-4">
        {TABS.map((t) => (
          <Link key={t.id} href={`?status=${t.id}`} aria-current={t.id === status ? 'page' : undefined} className={clsx('px-1 mr-5 h-10 flex items-center gap-1.5 text-[14px] -mb-px border-b-2', t.id === status ? 'border-ink font-semibold' : 'border-transparent text-muted hover:text-ink')}>
            {t.label}
            <span className="num text-[13px] text-muted font-normal">{counts[t.id] ?? 0}</span>
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <Empty title={status === 'open' ? 'No open issues' : `No ${status} issues`}>
          {status === 'open' ? 'When a run fails, loops, returns an empty or cut-off answer, or is unusually slow or expensive, it shows up here within seconds.' : status === 'resolved' ? 'Issues you mark resolved are kept here. They reopen if the problem comes back.' : 'Issues you ignore stay here and stop counting toward alerts.'}
        </Empty>
      ) : (
        <div className="panel overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Issue</th>
                <th className="hidden lg:table-cell">Runs per day, last 14 days</th>
                <th className="text-right">Runs hit</th>
                <th className="text-right">Last seen</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((i) => (
                <tr key={i.id} className="relative hover:bg-sunk/60">
                  <td className="max-w-[560px]">
                    <div className="flex items-center gap-2">
                      <IssueTypeTag type={i.type} />
                      <Link href={`/app/${projectId}/issues/${i.id}`} className="font-semibold truncate after:absolute after:inset-0">
                        {i.title}
                      </Link>
                    </div>
                    <p className="text-[13px] text-muted truncate mt-0.5">{i.detail}</p>
                  </td>
                  <td className="hidden lg:table-cell"><Sparkline values={i.spark} /></td>
                  <td className="num text-right">{i.occurrences}</td>
                  <td className="text-right text-[13px] whitespace-nowrap">
                    {fmtRelative(i.lastSeenAt)}
                    <div className="text-muted">first {fmtRelative(i.firstSeenAt)}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
