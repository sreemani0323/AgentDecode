import clsx from 'clsx'
import Link from 'next/link'
import { ActionButton } from '@/components/client'
import { LineChart, RunsChart } from '@/components/charts'
import { Onboarding } from '@/components/connect'
import { IssueTypeTag, PageHeader, Stat } from '@/components/ui'
import { requireProject } from '@/lib/auth'
import { env } from '@/lib/env'
import { fmtCost, fmtDuration, fmtNumber, fmtPct, fmtRelative } from '@/lib/format'
import { overview, RANGES, type Range } from '@/lib/queries'
import { loadSampleData } from '../actions'

export const metadata = { title: 'Overview' }

const pctDelta = (cur: number | null, prev: number | null) => (cur == null || prev == null || prev === 0 ? null : ((cur - prev) / prev) * 100)

export default async function OverviewPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ range?: string }> }) {
  const { projectId } = await params
  const { range: r } = await searchParams
  const range: Range = r === '24h' || r === '30d' ? r : '7d'
  const { project } = await requireProject(projectId)
  const data = await overview(projectId, range)

  if (!data.hasData) {
    return (
      <>
        <PageHeader title={`Connect ${project.name}`} description="Send your first trace. AgentDecode records every step your agent takes, then flags the runs that went wrong and why." />
        <Onboarding
          projectId={projectId}
          appUrl={env.appUrl}
          sampleAction={
            <ActionButton action={loadSampleData.bind(null, projectId)} pendingText="Loading sample runs…">
              Load sample data
            </ActionButton>
          }
        />
      </>
    )
  }

  const { cur, prev } = data
  return (
    <>
      <PageHeader
        title={project.name}
        description={RANGES[range].label}
        actions={
          <nav aria-label="Time range" className="flex rounded border border-line bg-panel p-0.5">
            {(Object.keys(RANGES) as Range[]).map((k) => (
              <Link key={k} href={`?range=${k}`} aria-current={k === range ? 'page' : undefined} className={clsx('px-2.5 h-7 flex items-center text-xs rounded-sm', k === range ? 'bg-ink text-panel' : 'text-muted hover:text-ink')}>
                {k}
              </Link>
            ))}
          </nav>
        }
      />

      <section className="panel grid grid-cols-2 lg:grid-cols-5 divide-x divide-line [&>*:nth-child(n+3)]:border-t lg:[&>*:nth-child(n+3)]:border-t-0 [&>*]:border-line">
        <Stat label="Runs" value={fmtNumber(cur.runs)} delta={pctDelta(cur.runs, prev.runs)} />
        <Stat label="Failed" value={fmtPct(cur.errorRate)} delta={pctDelta(cur.errorRate, prev.errorRate)} invert hint="Runs whose root step ended in an error" />
        <Stat label="Flagged" value={fmtPct(cur.flaggedRate)} delta={pctDelta(cur.flaggedRate, prev.flaggedRate)} invert hint="Runs with at least one detected problem: errors, loops, empty or truncated answers, slow or expensive runs" />
        <Stat label="p95 run time" value={fmtDuration(cur.p95)} delta={pctDelta(cur.p95, prev.p95)} invert />
        <Stat label="Spend" value={fmtCost(cur.cost)} delta={pctDelta(cur.cost, prev.cost)} invert hint={`${fmtNumber(cur.tokens)} tokens`} />
      </section>

      <div className="grid gap-4 mt-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="panel p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
            <h2 className="text-sm font-medium">Runs by outcome</h2>
            <div className="flex gap-3 text-2xs text-muted">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-ink/25" />Healthy</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-signal" />Flagged</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-err" />Failed</span>
            </div>
          </div>
          <RunsChart data={data.series} unit={data.bucket} />
        </section>

        <section className="panel">
          <div className="flex items-baseline justify-between px-4 pt-4 pb-2">
            <h2 className="text-sm font-medium">Top open issues</h2>
            <Link href={`/app/${projectId}/issues`} className="text-xs text-muted hover:text-ink">All issues</Link>
          </div>
          {data.topIssues.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-muted">No open issues in this period.</p>
          ) : (
            <ul className="divide-y divide-line">
              {data.topIssues.map((i) => (
                <li key={i.id}>
                  <Link href={`/app/${projectId}/issues/${i.id}`} className="block px-4 py-2.5 hover:bg-sunk/60">
                    <div className="flex items-center gap-2">
                      <IssueTypeTag type={i.type} />
                      <span className="text-2xs text-faint num ml-auto">{i.occurrences} runs · {fmtRelative(i.lastSeenAt)}</span>
                    </div>
                    <p className="text-sm mt-1 line-clamp-2">{i.title}</p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="grid gap-4 mt-4 lg:grid-cols-3">
        <section className="panel p-4">
          <h2 className="text-sm font-medium mb-2">p95 run time</h2>
          <LineChart data={data.series} unit={data.bucket} metric="p95" />
        </section>
        <section className="panel p-4">
          <h2 className="text-sm font-medium mb-2">Spend</h2>
          <LineChart data={data.series} unit={data.bucket} metric="cost" />
        </section>
        <section className="panel overflow-x-auto">
          <h2 className="text-sm font-medium px-4 pt-4 pb-1">Models</h2>
          {data.models.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-muted">No LLM calls recorded in this period.</p>
          ) : (
            <table className="table-base">
              <thead>
                <tr><th>Model</th><th className="text-right">Calls</th><th className="text-right">p50</th><th className="text-right">Spend</th></tr>
              </thead>
              <tbody>
                {data.models.map((m) => (
                  <tr key={m.model}>
                    <td className="font-mono text-xs truncate max-w-[140px]" title={m.model}>{m.model}</td>
                    <td className="num text-right">{fmtNumber(m.calls)}</td>
                    <td className="num text-right">{fmtDuration(m.p50)}</td>
                    <td className="num text-right">{fmtCost(m.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </>
  )
}
