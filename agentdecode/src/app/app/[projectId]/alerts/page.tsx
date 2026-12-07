import clsx from 'clsx'
import { ActionButton } from '@/components/client'
import { PageHeader } from '@/components/ui'
import { requireProject } from '@/lib/auth'
import { env } from '@/lib/env'
import { fmtCost, fmtDuration, fmtRelative } from '@/lib/format'
import { listAlerts } from '@/lib/queries'
import { deleteAlert, testAlert, toggleAlert } from '../../actions'
import { AlertForm } from './form'

export const metadata = { title: 'Alerts' }

const DESCRIBE: Record<string, (t: number, w: number) => string> = {
  error_rate: (t, w) => `More than ${t}% of runs fail over ${w} min`,
  p95_latency_ms: (t, w) => `p95 run time above ${fmtDuration(t)} over ${w} min`,
  cost_usd: (t, w) => `Spend above ${fmtCost(t)} in ${w} min`,
  new_issue: () => 'A new issue appears, or a resolved one comes back',
}

export default async function AlertsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const { user } = await requireProject(projectId)
  const { rules, events } = await listAlerts(projectId)
  const ruleName = new Map(rules.map((r) => [r.id, r.name]))

  return (
    <>
      <PageHeader title="Alerts" description="Get an email or a Slack/Discord/webhook message when your agent starts failing, slows down, or costs more than expected." />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] items-start">
        <div className="space-y-4">
          {rules.length === 0 ? (
            <div className="panel p-5 text-sm text-muted">No alerts yet. A good first one: email me when a new issue appears.</div>
          ) : (
            <ul className="panel divide-y divide-line">
              {rules.map((r) => (
                <li key={r.id} className="p-4 flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={clsx('h-2 w-2 rounded-full', r.enabled ? 'bg-ok' : 'bg-faint')} aria-hidden />
                      <span className="font-medium">{r.name}</span>
                      {!r.enabled && <span className="text-2xs text-muted">Paused</span>}
                    </div>
                    <p className="text-sm text-muted mt-0.5">{DESCRIBE[r.metric](r.threshold, r.windowMinutes)}</p>
                    <p className="text-xs text-faint mt-0.5 truncate">
                      {r.channel === 'email' ? 'Email' : 'Webhook'} → {r.target}
                      {r.lastTriggeredAt && ` · last fired ${fmtRelative(r.lastTriggeredAt)}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <ActionButton action={testAlert.bind(null, projectId, r.id)} className="btn-ghost" pendingText="Sending…">Send test</ActionButton>
                    <ActionButton action={toggleAlert.bind(null, projectId, r.id, !r.enabled)} className="btn-ghost" showResult={false}>{r.enabled ? 'Pause' : 'Resume'}</ActionButton>
                    <ActionButton action={deleteAlert.bind(null, projectId, r.id)} className="btn-ghost text-err" confirm={`Delete the alert "${r.name}"?`} showResult={false}>Delete</ActionButton>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <section className="panel">
            <h2 className="text-sm font-medium px-4 pt-4 pb-2">Recent notifications</h2>
            {events.length === 0 ? (
              <p className="px-4 pb-4 text-sm text-muted">Nothing sent yet.</p>
            ) : (
              <ul className="divide-y divide-line">
                {events.map((e) => (
                  <li key={e.id} className="px-4 py-2.5 text-sm">
                    <div className="flex items-center gap-2">
                      <span className={clsx('text-2xs font-medium', e.delivered ? 'text-ok' : 'text-err')}>{e.delivered ? 'Sent' : 'Not delivered'}</span>
                      <span className="text-2xs text-faint">{ruleName.get(e.ruleId)} · {fmtRelative(e.createdAt)}</span>
                    </div>
                    <p className="truncate">{e.message}</p>
                    {e.error && <p className="text-xs text-err truncate">{e.error}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <section className="panel p-5">
          <h2 className="font-medium mb-4">New alert</h2>
          <AlertForm projectId={projectId} defaultEmail={user.email} emailReady={!!env.email.resendKey} />
        </section>
      </div>
    </>
  )
}
