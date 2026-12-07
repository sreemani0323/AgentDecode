import clsx from 'clsx'
import Link from 'next/link'
import { Empty, IssueTypeTag, PageHeader, StatusDot } from '@/components/ui'
import { requireProject } from '@/lib/auth'
import { fmtCost, fmtDuration, fmtNumber, fmtPct, fmtRelative } from '@/lib/format'
import { releaseIssues, releaseStats, releaseTools, sampleRuns, type SampleRun } from '@/lib/queries'
import { compareReleases, firstDivergence, MIN_RUNS, rate, type Comparison, type ReleaseStat } from '@/lib/releases'

export const metadata = { title: 'Releases' }

/*
 * Answers "did my last deploy make the agent worse?". The list reads newest first, each release
 * judged against the one before it. Below it, a side-by-side comparison of any two releases:
 * the numbers, the issues that are new or gone, tool failures, and one run from each.
 */
export default async function ReleasesPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ base?: string; head?: string }> }) {
  const { projectId } = await params
  const sp = await searchParams
  await requireProject(projectId)
  const releases = await releaseStats(projectId)

  if (releases.length === 0) {
    return (
      <>
        <PageHeader title="Releases" description="Compare your agent before and after each deploy, so a change that makes it worse is caught the same day." />
        <Empty title="No releases recorded yet">
          <p>Tell AgentDecode which version of your app produced each run. Set one environment variable where your agent runs:</p>
          <pre className="mt-3 text-left text-[13px] font-mono bg-sunk rounded-md px-3 py-2 overflow-x-auto">AGENTDECODE_RELEASE=1.4.0</pre>
          <p className="mt-3">
            On Vercel, Render, Railway and Heroku the SDKs pick up the git commit automatically, so this page may fill in on your next deploy. With OpenTelemetry, set the{' '}
            <code className="font-mono">service.version</code> resource attribute. <Link className="link" href="/docs#releases">How releases work</Link>
          </p>
        </Empty>
      </>
    )
  }

  const byName = new Map(releases.map((r) => [r.release, r]))
  const head = byName.get(sp.head ?? '') ?? releases[0]
  const base = byName.get(sp.base ?? '') ?? releases[releases.indexOf(head) + 1] ?? null

  return (
    <>
      <PageHeader title="Releases" description="Each release compared with the one before it. A change only counts when it is big enough to matter and unlikely to be chance." />

      <section className="panel overflow-x-auto" aria-labelledby="list-h">
        <h2 id="list-h" className="sr-only">All releases</h2>
        <table className="table-base">
          <thead>
            <tr>
              <th>Release</th>
              <th>Compared with the one before</th>
              <th className="text-right">Runs</th>
              <th className="text-right">With problems</th>
              <th className="text-right hidden md:table-cell">Failed</th>
              <th className="text-right hidden lg:table-cell">Slowest 5%</th>
              <th className="text-right hidden lg:table-cell">Cost per run</th>
              <th className="text-right hidden sm:table-cell">First seen</th>
            </tr>
          </thead>
          <tbody>
            {releases.map((r, i) => {
              const prev = releases[i + 1]
              const c = prev ? compareReleases(prev, r) : null
              const selected = r.release === head.release
              return (
                <tr key={r.release} className={clsx('relative hover:bg-sunk/60', selected && 'bg-sunk/70')}>
                  <td className="font-mono text-[13px] max-w-[200px] truncate" title={r.release}>
                    <Link
                      className="font-semibold after:absolute after:inset-0"
                      href={`?head=${encodeURIComponent(r.release)}${prev ? `&base=${encodeURIComponent(prev.release)}` : ''}#compare`}
                      aria-current={selected ? 'true' : undefined}
                    >
                      {r.release}
                    </Link>
                    {i === 0 && <span className="ml-2 font-sans text-[12px] text-muted">latest</span>}
                  </td>
                  <td className="text-[13px]">{c ? <VerdictText c={c} /> : <span className="text-muted">First release recorded</span>}</td>
                  <td className="num text-right">{fmtNumber(r.runs)}</td>
                  <td className="num text-right">{fmtPct(rate(r.problems, r.runs))}</td>
                  <td className="num text-right hidden md:table-cell">{fmtPct(rate(r.failed, r.runs))}</td>
                  <td className="num text-right hidden lg:table-cell">{fmtDuration(r.p95)}</td>
                  <td className="num text-right hidden lg:table-cell">{fmtCost(r.costPerRun)}</td>
                  <td className="text-right text-[13px] text-muted whitespace-nowrap hidden sm:table-cell" title={r.firstSeen.toISOString()}>{fmtRelative(r.firstSeen)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </section>

      {base ? (
        <Compare projectId={projectId} base={base} head={head} releases={releases} />
      ) : (
        <p className="mt-6 text-muted">
          Only one release so far. When runs from the next one arrive, this page compares the two.
        </p>
      )}
    </>
  )
}

function VerdictText({ c }: { c: Comparison }) {
  const word = { worse: 'Worse', better: 'Better', same: 'No clear change', too_early: 'Too early to say' }[c.verdict]
  return (
    <span title={c.summary}>
      <span className={clsx('font-semibold', c.verdict === 'worse' ? 'text-signal-ink' : c.verdict === 'too_early' || c.verdict === 'same' ? 'text-muted' : '')}>{word}</span>
      {(c.verdict === 'worse' || c.verdict === 'better') && <span className="text-muted">: {c.summary.split(': ')[1]}</span>}
    </span>
  )
}

async function Compare({ projectId, base, head, releases }: { projectId: string; base: ReleaseStat; head: ReleaseStat; releases: ReleaseStat[] }) {
  const [issues, tools, samples] = await Promise.all([
    releaseIssues(projectId, base.release, head.release),
    releaseTools(projectId, base.release, head.release),
    sampleRuns(projectId, base.release, head.release),
  ])
  const c = compareReleases(base, head)
  const fresh = issues.filter((i) => i.headRuns > 0 && i.baseRuns === 0)
  const gone = issues.filter((i) => i.headRuns === 0 && i.baseRuns > 0)
  const both = issues.filter((i) => i.headRuns > 0 && i.baseRuns > 0)

  const metrics: { label: string; from: string; to: string; worse: boolean | null }[] = [
    { label: 'Runs', from: fmtNumber(base.runs), to: fmtNumber(head.runs), worse: null },
    ...(['problems', 'failed', 'p95', 'cost'] as const).map((m) => {
      const ch = c.changes.find((x) => x.metric === m)
      const label = { problems: 'Runs with problems', failed: 'Failed runs', p95: 'Slowest 5% of runs', cost: 'Cost per run' }[m]
      const f = (r: ReleaseStat) =>
        m === 'problems' ? fmtPct(rate(r.problems, r.runs)) : m === 'failed' ? fmtPct(rate(r.failed, r.runs)) : m === 'p95' ? fmtDuration(r.p95) : fmtCost(r.costPerRun)
      return { label, from: f(base), to: f(head), worse: ch ? ch.direction === 'worse' : null }
    }),
  ]

  return (
    <section id="compare" className="mt-8 scroll-mt-6" aria-labelledby="compare-h">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-3">
        <div>
          <h2 id="compare-h" className="text-[20px] font-bold">
            <span className="font-mono">{head.release}</span> compared with <span className="font-mono">{base.release}</span>
          </h2>
          <p className={clsx('mt-1', c.verdict === 'worse' ? 'text-signal-ink font-semibold' : 'text-muted')}>{c.summary}</p>
        </div>
        <form className="flex flex-wrap items-end gap-2 text-[13px]" action="#compare">
          <label className="flex flex-col gap-1">
            <span className="text-muted font-semibold">Before</span>
            <select name="base" defaultValue={base.release} className="input h-9 py-0 font-mono text-[13px]">
              {releases.map((r) => <option key={r.release} value={r.release}>{r.release}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted font-semibold">After</span>
            <select name="head" defaultValue={head.release} className="input h-9 py-0 font-mono text-[13px]">
              {releases.map((r) => <option key={r.release} value={r.release}>{r.release}</option>)}
            </select>
          </label>
          <button className="btn-secondary btn-sm h-9" type="submit">Compare</button>
        </form>
      </div>

      <div className="panel overflow-x-auto">
        <table className="table-base">
          <thead>
            <tr><th>Measure</th><th className="text-right font-mono">{base.release}</th><th className="text-right font-mono">{head.release}</th><th className="text-right">Change</th></tr>
          </thead>
          <tbody>
            {metrics.map((m) => (
              <tr key={m.label}>
                <td>{m.label}</td>
                <td className="num text-right text-muted">{m.from}</td>
                <td className={clsx('num text-right', m.worse && 'text-signal-ink font-semibold')}>{m.to}</td>
                <td className="text-right text-[13px]">
                  {m.worse === null ? <span className="text-muted">{m.label === 'Runs' ? '' : 'No clear change'}</span> : m.worse ? <span className="text-signal-ink font-semibold">Worse</span> : 'Better'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {c.verdict === 'too_early' && <p className="px-5 py-3 text-[13px] text-muted border-t border-line">Each release needs {MIN_RUNS} runs before changes are judged. The numbers above are shown as they are.</p>}
      </div>

      <div className="grid gap-5 mt-5 lg:grid-cols-2">
        <section className="panel" aria-labelledby="issues-h">
          <h3 id="issues-h" className="font-bold px-5 pt-5 pb-3">Issues</h3>
          {issues.length === 0 ? (
            <p className="px-5 pb-5 text-muted">No issues in runs from either release.</p>
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {[...fresh.map((i) => ['New in ' + head.release, i] as const), ...both.map((i) => ['In both', i] as const), ...gone.map((i) => ['Gone in ' + head.release, i] as const)].map(([group, i]) => (
                <li key={i.id}>
                  <Link href={`/app/${projectId}/issues/${i.id}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 px-5 py-3 hover:bg-sunk/60">
                    <span className="min-w-0">
                      <span className={clsx('block text-[12px] font-semibold', group.startsWith('New') ? 'text-signal-ink' : 'text-muted')}>{group}</span>
                      <span className="flex items-center gap-2 mt-0.5">
                        <IssueTypeTag type={i.type} />
                        <span className="font-semibold truncate">{i.title}</span>
                      </span>
                    </span>
                    <span className="text-right text-[13px] num whitespace-nowrap">
                      <span className="text-muted">{i.baseRuns}</span> → <span className="font-semibold">{i.headRuns}</span>
                      <span className="block text-muted">runs</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel overflow-x-auto" aria-labelledby="rtools-h">
          <h3 id="rtools-h" className="font-bold px-5 pt-5 pb-3">Tool fail rates</h3>
          {tools.length === 0 ? (
            <p className="px-5 pb-5 text-muted">No tool calls in runs from either release.</p>
          ) : (
            <table className="table-base">
              <thead>
                <tr><th>Tool</th><th className="text-right font-mono">{base.release}</th><th className="text-right font-mono">{head.release}</th></tr>
              </thead>
              <tbody>
                {tools.map((t) => {
                  const worse = t.headRate != null && t.baseRate != null && t.headRate - t.baseRate >= 5
                  return (
                    <tr key={t.name}>
                      <td className="font-mono text-[13px] max-w-[180px] truncate" title={t.name}>{t.name}</td>
                      <td className="num text-right text-muted">{t.baseRate == null ? 'Not called' : fmtPct(t.baseRate)}</td>
                      <td className={clsx('num text-right', worse && 'text-signal-ink font-semibold')}>{t.headRate == null ? 'Not called' : fmtPct(t.headRate)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <SideBySide projectId={projectId} base={samples.base} head={samples.head} baseName={base.release} headName={head.release} />
    </section>
  )
}

/** One run from each release, step by step, with the first step where they differ marked. */
function SideBySide({ projectId, base, head, baseName, headName }: { projectId: string; base: SampleRun | null; head: SampleRun | null; baseName: string; headName: string }) {
  if (!base || !head) return null
  const split = firstDivergence(base.steps.map((s) => s.name), head.steps.map((s) => s.name))
  const column = (r: SampleRun, release: string, label: string) => (
    <div className="panel min-w-0">
      <div className="px-5 pt-4 pb-3 border-b border-line">
        <p className="text-[12px] font-semibold text-muted">{label} <span className="font-mono">{release}</span></p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1">
          <Link href={`/app/${projectId}/traces/${r.id}`} className="font-semibold link">{r.name || 'Untitled run'}</Link>
          <StatusDot status={r.status} flagged={r.issueCount > 0} />
          <span className="text-[13px] text-muted num">{fmtDuration(r.durationMs)}</span>
        </div>
      </div>
      <ol className="py-2">
        {r.steps.map((s, i) => (
          <li key={i} className={clsx('grid grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-2 px-5 py-1 text-[13px]', i === split && 'bg-sunk')}>
            <span className="num text-muted">{i + 1}</span>
            <span className="font-mono truncate" title={s.name}>{s.name}</span>
            <span className={clsx('text-[12px]', s.failed ? 'text-signal-ink font-semibold' : 'text-muted')}>{s.failed ? 'Failed' : s.kind}</span>
          </li>
        ))}
      </ol>
    </div>
  )
  return (
    <section className="mt-5" aria-labelledby="sbs-h">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
        <h3 id="sbs-h" className="font-bold">One run from each, step by step</h3>
        <p className="text-[13px] text-muted">
          {split === -1 ? 'Both runs took the same steps.' : `They take different paths from step ${split + 1} (shaded).`}
        </p>
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        {column(base, baseName, head.issueCount > 0 && base.issueCount === 0 ? 'A clean run from' : 'A run from')}
        {column(head, headName, head.issueCount > 0 ? 'A run with a problem from' : 'A run from')}
      </div>
    </section>
  )
}

