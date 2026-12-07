import clsx from 'clsx'
import Link from 'next/link'
import { ActionButton } from '@/components/client'
import { LineChart, RunsChart } from '@/components/charts'
import { Onboarding } from '@/components/connect'
import { IssueTypeTag, PageHeader, Stat } from '@/components/ui'
import { requireProject } from '@/lib/auth'
import { env } from '@/lib/env'
import { fmtCost, fmtDuration, fmtNumber, fmtPct, fmtRelative } from '@/lib/format'
import { assessHealth, type Health } from '@/lib/health'
import { healthInput, listKeys, overview, RANGES, releaseStats, type Range, type ToolStat } from '@/lib/queries'
import { compareReleases } from '@/lib/releases'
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
    const liveKey = (await listKeys(projectId)).find((k) => !k.revokedAt && k.scope === 'ingest')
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
  const [hi, releases] = await Promise.all([healthInput(projectId), releaseStats(projectId, 30, 2)])
  const health = assessHealth(hi)
  // The newest release, judged against the one before it, if it is from the last 7 days.
  const latest = releases.length === 2 && Date.now() - releases[0].firstSeen.getTime() < 7 * 86_400_000 ? compareReleases(releases[1], releases[0]) : null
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

      <HealthLine health={health} projectId={projectId} />
      {latest && (latest.verdict === 'worse' || latest.verdict === 'better') && (
        <ReleaseNote projectId={projectId} release={releases[0].release} since={releases[0].firstSeen} worse={latest.verdict === 'worse'} summary={latest.summary} />
      )}

      <p className="text-[15px] text-muted mb-5 max-w-measure">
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

      <ToolsPanel tools={data.tools} projectId={projectId} />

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

      <div className="grid gap-5 mt-5 lg:grid-cols-2">
        <section className="panel p-5">
          <h2 className="font-bold mb-2">Slowest 5% of runs</h2>
          <LineChart data={data.series} unit={data.bucket} metric="p95" />
        </section>
        <section className="panel p-5">
          <h2 className="font-bold mb-2">Spend</h2>
          <LineChart data={data.series} unit={data.bucket} metric="cost" />
        </section>
      </div>

      <ModelsPanel models={data.models} projectId={projectId} totalCost={cur.cost} />
    </>
  )
}

/*
 * The health line answers "is my agent OK right now?" before anything else on the page.
 * Its color follows DESIGN.md: orange only when AgentDecode found a problem, green only for "all good".
 */
function HealthLine({ health, projectId }: { health: Health; projectId: string }) {
  const tone = {
    failing: { bar: 'border-l-signal', dot: 'bg-signal', word: 'text-signal-ink' },
    degraded: { bar: 'border-l-signal/60', dot: 'bg-signal/60', word: 'text-signal-ink' },
    healthy: { bar: 'border-l-ok', dot: 'bg-ok', word: 'text-ok' },
    quiet: { bar: 'border-l-line-strong', dot: 'bg-faint', word: 'text-muted' },
  }[health.level]
  const href =
    health.link?.kind === 'tool'
      ? `/app/${projectId}/traces?tool=${encodeURIComponent(health.link.name)}&failed=1`
      : health.link?.kind === 'issue'
        ? `/app/${projectId}/issues/${health.link.id}`
        : null
  return (
    <section aria-label="Health right now" className={clsx('panel border-l-[4px] px-5 py-4 mb-4 flex flex-wrap items-center gap-x-5 gap-y-2', tone.bar)}>
      <div className="flex items-center gap-2.5 shrink-0">
        <span className={clsx('h-2.5 w-2.5 rounded-full', tone.dot, health.level === 'failing' && 'animate-pulse motion-reduce:animate-none')} aria-hidden="true" />
        <span className="text-[13px] font-semibold text-muted">Right now</span>
        <span className={clsx('text-[19px] font-bold', tone.word)}>{health.title}</span>
      </div>
      <p className="min-w-0 flex-1 text-[15px]">
        {health.summary}
        {health.cause && <> <span className="font-semibold">{health.cause}</span></>}
      </p>
      {href && (
        <Link href={href} className="btn-secondary btn-sm shrink-0">
          {health.link?.kind === 'tool' ? 'See the failed runs' : 'Open the issue'}
        </Link>
      )}
    </section>
  )
}

/** A deploy changed things: say so next to the health line, with a link to the comparison. */
function ReleaseNote({ projectId, release, since, worse, summary }: { projectId: string; release: string; since: Date; worse: boolean; summary: string }) {
  return (
    <section aria-label="Latest release" className={clsx('panel px-5 py-3 mb-4 flex flex-wrap items-center gap-x-4 gap-y-2', worse && 'border-signal/50')}>
      <p className="min-w-0 flex-1 text-[15px]">
        <span className="text-muted">Release </span>
        <span className="font-mono font-semibold">{release}</span>
        <span className="text-muted"> (first seen {fmtRelative(since)}). </span>
        <span className={worse ? 'text-signal-ink font-semibold' : undefined}>{summary}</span>
      </p>
      <Link href={`/app/${projectId}/releases?head=${encodeURIComponent(release)}#compare`} className="btn-secondary btn-sm shrink-0">Compare releases</Link>
    </section>
  )
}

/** Fail rate as text plus a thin bar, so the eye finds the worst tool without reading every number. */
function RateBar({ rate }: { rate: number }) {
  return (
    <span className="inline-flex items-center gap-2 justify-end w-full">
      <span className={clsx('num', rate >= 10 ? 'text-signal-ink font-semibold' : rate > 0 ? '' : 'text-muted')}>{fmtPct(rate)}</span>
      <span className="hidden sm:block h-1.5 w-16 rounded-full bg-sunk overflow-hidden" aria-hidden="true">
        <span className={clsx('block h-full', rate >= 10 ? 'bg-signal' : 'bg-bar/60')} style={{ width: `${Math.min(100, Math.max(rate > 0 ? 4 : 0, rate))}%` }} />
      </span>
    </span>
  )
}

function Trend({ cur, prev }: { cur: number; prev: number | null }) {
  if (prev == null) return <span className="text-muted">New</span>
  const d = cur - prev
  if (Math.abs(d) < 1) return <span className="text-muted">Steady</span>
  return <span className={d > 0 ? 'text-signal-ink font-semibold' : 'text-muted'}>{d > 0 ? 'Up' : 'Down'} {Math.abs(Math.round(d))} pts</span>
}

function ToolsPanel({ tools, projectId }: { tools: ToolStat[]; projectId: string }) {
  return (
    <section className="panel mt-5 overflow-x-auto" aria-labelledby="tools-h">
      <div className="px-5 pt-5 pb-3">
        <h2 id="tools-h" className="text-[17px] font-bold">Tools</h2>
        <p className="text-[13px] text-muted mt-0.5 max-w-measure">
          Each tool your agent called, the most failures first. A call counts as failed if it raised an error or returned one, like <code className="font-mono">{'{"error": ...}'}</code> or <code className="font-mono">{'{"ok": false}'}</code>.
        </p>
      </div>
      {tools.length === 0 ? (
        <p className="px-5 pb-5 text-muted">No tool calls recorded in this period. Record tools with <code className="font-mono">@ad.observe(kind=&quot;tool&quot;)</code> to see them here.</p>
      ) : (
        <table className="table-base">
          <thead>
            <tr>
              <th>Tool</th>
              <th className="text-right">Calls</th>
              <th className="text-right">Failed</th>
              <th className="text-right">Fail rate</th>
              <th className="text-right hidden lg:table-cell" title="Change in fail rate from the previous period, in percentage points">Change</th>
              <th className="text-right" title="Median call time">Typical</th>
              <th className="text-right hidden xl:table-cell" title="95th percentile call time">Slowest 5%</th>
            </tr>
          </thead>
          <tbody>
            {tools.map((t) => (
              <tr key={t.name}>
                <td className="font-mono text-[13px] max-w-[220px] truncate" title={t.name}>
                  <Link className="hover:underline" href={`/app/${projectId}/traces?tool=${encodeURIComponent(t.name)}`}>{t.name}</Link>
                </td>
                <td className="num text-right">{fmtNumber(t.calls)}</td>
                <td className="num text-right">
                  {t.failed > 0 ? (
                    <Link className="link" href={`/app/${projectId}/traces?tool=${encodeURIComponent(t.name)}&failed=1`} title={`See the ${plural(t.failedRuns, 'run')} where ${t.name} failed`}>
                      {fmtNumber(t.failed)}
                    </Link>
                  ) : (
                    <span className="text-muted">0</span>
                  )}
                </td>
                <td className="text-right"><RateBar rate={t.failRate} /></td>
                <td className="text-right text-[13px] num hidden lg:table-cell"><Trend cur={t.failRate} prev={t.prevFailRate} /></td>
                <td className="num text-right">{fmtDuration(t.p50)}</td>
                <td className="num text-right hidden xl:table-cell">{fmtDuration(t.p95)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

type ModelRow = { model: string; calls: number; failed: number; cost: number; tokens: number; p50: number | null; p95: number | null }

function ModelsPanel({ models, projectId, totalCost }: { models: ModelRow[]; projectId: string; totalCost: number }) {
  return (
    <section className="panel mt-5 overflow-x-auto" aria-labelledby="models-h">
      <div className="px-5 pt-5 pb-3">
        <h2 id="models-h" className="text-[17px] font-bold">Models</h2>
        <p className="text-[13px] text-muted mt-0.5">Where your spend goes, the most expensive first.</p>
      </div>
      {models.length === 0 ? (
        <p className="px-5 pb-5 text-muted">No model calls recorded in this period.</p>
      ) : (
        <table className="table-base">
          <thead>
            <tr>
              <th>Model</th>
              <th className="text-right">Calls</th>
              <th className="text-right">Errors</th>
              <th className="text-right" title="Median call time">Typical</th>
              <th className="text-right hidden xl:table-cell" title="95th percentile call time">Slowest 5%</th>
              <th className="text-right hidden lg:table-cell">Per call</th>
              <th className="text-right">Spend</th>
              <th className="text-right hidden xl:table-cell">Share of spend</th>
            </tr>
          </thead>
          <tbody>
            {models.map((m) => (
              <tr key={m.model}>
                <td className="font-mono text-[13px] max-w-[220px] truncate" title={m.model}>
                  <Link className="hover:underline" href={`/app/${projectId}/traces?model=${encodeURIComponent(m.model)}`}>{m.model}</Link>
                </td>
                <td className="num text-right">{fmtNumber(m.calls)}</td>
                <td className={clsx('num text-right', m.failed > 0 ? 'text-signal-ink font-semibold' : 'text-muted')}>{fmtNumber(m.failed)}</td>
                <td className="num text-right">{fmtDuration(m.p50)}</td>
                <td className="num text-right hidden xl:table-cell">{fmtDuration(m.p95)}</td>
                <td className="num text-right hidden lg:table-cell">{fmtCost(m.calls ? m.cost / m.calls : 0)}</td>
                <td className="num text-right">{fmtCost(m.cost)}</td>
                <td className="num text-right text-muted hidden xl:table-cell">{totalCost > 0 ? fmtPct((m.cost / totalCost) * 100) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
