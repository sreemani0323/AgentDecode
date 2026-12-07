import clsx from 'clsx'
import Link from 'next/link'
import { ActionButton } from '@/components/client'
import { LineChart, RunsChart } from '@/components/charts'
import { Onboarding } from '@/components/connect'
import { IssueTypeTag, PageHeader, Stat } from '@/components/ui'
import { requireProject } from '@/lib/auth'
import { env } from '@/lib/env'
import { fmtCost, fmtDuration, fmtNumber, fmtPct, fmtRelative } from '@/lib/format'
import { listKeys, overview, RANGES, type Range } from '@/lib/queries'
import { openExampleProject } from '../actions'

export const metadata = { title: 'Overview' }

const pctDelta = (cur: number | null, prev: number | null) => (cur == null || prev == null || prev === 0 ? null : ((cur - prev) / prev) * 100)
const plural = (n: number, one: string, many = `${one}s`) => `${fmtNumber(n)} ${n === 1 ? one : many}`

/*
 * Overview answers, in order: is anything wrong right now, how bad, and is it getting worse.
 * A one-sentence summary comes first so the page can be understood without reading a chart.
 */
export default async function OverviewPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ range?: string }> }) {
  const { projectId } = await params
  const { range: r } = await searchParams
  const range: Range = r === '24h' || r === '30d' ? r : '7d'
  const { project } = await requireProject(projectId)
  const data = await overview(projectId, range)

  if (!data.hasData) {
    const liveKey = (await listKeys(projectId)).find((k) => !k.revokedAt)
    return (
      <>
        <PageHeader
          title="Connect your agent"
          description={`Three steps, about five minutes. Once ${project.name} sends its first run, this page shows how your agent is doing and what's going wrong.`}
        />
        <Onboarding
          projectId={projectId}
          appUrl={env.appUrl}
          existingKey={liveKey?.prefix}
          exampleAction={
            <ActionButton action={openExampleProject} pendingText="Creating example project…" className="btn-secondary w-full">
              Open example project
            </ActionButton>
          }
        />
      </>
    )
  }

  const { cur, prev } = data
  const open = data.openIssues
  return (
    <>
      <PageHeader
        title={project.name}
        actions={
          <nav aria-label="Time range" className="flex rounded-md border border-line-strong bg-panel p-0.5">
            {(Object.keys(RANGES) as Range[]).map((k) => (
              <Link
                key={k}
                href={`?range=${k}`}
                aria-current={k === range ? 'page' : undefined}
                className={clsx('px-3 h-8 flex items-center text-[13px] rounded', k === range ? 'bg-ink text-panel font-semibold' : 'text-muted hover:text-ink')}
              >
                {RANGES[k].label.replace('Last ', '')}
              </Link>
            ))}
          </nav>
        }
      />

      <p className="text-[17px] -mt-3 mb-6 max-w-measure">
        {RANGES[range].label}: {plural(cur.runs, 'run')}
        {cur.runs > 0 && (
          <>
            , of which{' '}
            <strong className={cur.withIssues ? 'text-signal-ink' : undefined}>
              {fmtNumber(cur.withIssues)} {cur.withIssues === 1 ? 'had a problem' : 'had problems'}
            </strong>{' '}
            ({fmtPct(cur.flaggedRate)})
          </>
        )}
        .{' '}
        {open > 0 ? (
          <>
            <Link href={`/app/${projectId}/issues`} className="link">{plural(open, 'open issue')}</Link> {open === 1 ? 'needs' : 'need'} a look.
          </>
        ) : (
          'No open issues.'
        )}
      </p>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="panel" aria-labelledby="attention-h">
          <div className="flex items-baseline justify-between px-5 pt-5 pb-3">
            <h2 id="attention-h" className="text-[17px] font-bold">Needs attention</h2>
            <Link href={`/app/${projectId}/issues`} className="text-[14px] text-muted hover:text-ink">All issues</Link>
          </div>
          {data.topIssues.length === 0 ? (
            <p className="px-5 pb-5 text-muted">Nothing open in this period. New problems appear here as soon as a run hits one.</p>
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {data.topIssues.map((i) => (
                <li key={i.id}>
                  <Link href={`/app/${projectId}/issues/${i.id}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 px-5 py-3.5 hover:bg-sunk/60">
                    <span className="min-w-0">
                      <span className="flex items-center gap-2">
                        <IssueTypeTag type={i.type} />
                        <span className="font-semibold truncate">{i.title}</span>
                      </span>
                    </span>
                    <span className="text-right text-[13px] text-muted num whitespace-nowrap">
                      <span className="block text-ink font-semibold">{plural(i.occurrences, 'run')}</span>
                      last {fmtRelative(i.lastSeenAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel grid grid-cols-2 divide-x divide-y divide-line [&>*:nth-child(2)]:border-t-0 [&>*:first-child]:border-t-0" aria-label="Key numbers">
          <Stat label="Runs" value={fmtNumber(cur.runs)} delta={pctDelta(cur.runs, prev.runs)} />
          <Stat label="Runs with problems" value={fmtPct(cur.flaggedRate)} delta={pctDelta(cur.flaggedRate, prev.flaggedRate)} invert hint="Errors, loops, empty or cut-off answers, slow or expensive runs" />
          <Stat label="Slowest 5% take" value={fmtDuration(cur.p95)} delta={pctDelta(cur.p95, prev.p95)} invert hint="95th percentile run time" />
          <Stat label="Spend" value={fmtCost(cur.cost)} delta={pctDelta(cur.cost, prev.cost)} invert hint={`${fmtNumber(cur.tokens)} tokens`} />
        </section>
      </div>

      <section className="panel p-5 mt-5" aria-labelledby="runs-h">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
          <h2 id="runs-h" className="text-[17px] font-bold">Runs over time</h2>
          <div className="flex gap-4 text-[13px] text-muted">
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-bar/35" />No problems</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-signal/50" />Flagged</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-signal" />Failed</span>
          </div>
        </div>
        <RunsChart data={data.series} unit={data.bucket} />
      </section>

      <div className="grid gap-5 mt-5 lg:grid-cols-3">
        <section className="panel p-5">
          <h2 className="font-bold mb-2">Slowest 5% of runs</h2>
          <LineChart data={data.series} unit={data.bucket} metric="p95" />
        </section>
        <section className="panel p-5">
          <h2 className="font-bold mb-2">Spend</h2>
          <LineChart data={data.series} unit={data.bucket} metric="cost" />
        </section>
        <section className="panel overflow-x-auto">
          <h2 className="font-bold px-5 pt-5 pb-1">Models</h2>
          {data.models.length === 0 ? (
            <p className="px-5 pb-5 text-muted">No model calls recorded in this period.</p>
          ) : (
            <table className="table-base">
              <thead>
                <tr><th>Model</th><th className="text-right">Calls</th><th className="text-right">Typical</th><th className="text-right">Spend</th></tr>
              </thead>
              <tbody>
                {data.models.map((m) => (
                  <tr key={m.model}>
                    <td className="font-mono text-[13px] truncate max-w-[150px]" title={m.model}>{m.model}</td>
                    <td className="num text-right">{fmtNumber(m.calls)}</td>
                    <td className="num text-right" title="Median call time">{fmtDuration(m.p50)}</td>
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
