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

const win = (m: number) => (m % 1440 === 0 ? (m === 1440 ? 'a day' : `${m / 1440} days`) : m % 60 === 0 ? (m === 60 ? 'an hour' : `${m / 60} hours`) : `${m} minutes`)

const DESCRIBE: Record<string, (t: number, w: number) => string> = {
  error_rate: (t, w) => `When more than ${t}% of runs fail in ${win(w)}`,
  p95_latency_ms: (t, w) => `When the slowest 5% of runs take longer than ${fmtDuration(t)} in ${win(w)}`,
  cost_usd: (t, w) => `When spend goes above ${fmtCost(t)} in ${win(w)}`,
  new_issue: () => 'When a new issue appears, or a resolved one comes back',
}

/*
 * Alerts are the product's only interruption, so they are opt-in and each one says exactly when it fires.
 * Pausing is reversible (toast with Undo); deleting asks first.
 */
export default async function AlertsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const { user } = await requireProject(projectId)
  const { rules, events } = await listAlerts(projectId)
  const ruleName = new Map(rules.map((r) => [r.id, r.name]))

  return (
    <>
      <PageHeader
        title="Alerts"
        description="Get an email, or a message in Slack, Discord or any webhook, when your agent starts failing, slows down or costs more than you expect. Nothing is sent unless you set it up here."
      />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] items-start">
        <div className="space-y-5">
          {rules.length === 0 ? (
            <div className="panel p-5">
              <p className="font-semibold">No alerts yet</p>
              <p className="text-muted mt-1 max-w-measure">A good first alert: email me when a new issue appears. That covers loops, errors and empty answers without tuning any numbers. The form on this page is set up for it.</p>
            </div>
          ) : (
            <ul className="panel divide-y divide-line" aria-label="Your alerts">
              {rules.map((r) => (
                <li key={r.id} className="p-5 flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{r.name}</span>
                      <span className={clsx('text-[13px]', r.enabled ? 'text-muted' : 'rounded border border-line-strong px-1.5 text-muted')}>{r.enabled ? 'On' : 'Paused'}</span>
                    </div>
                    <p className="mt-0.5">{DESCRIBE[r.metric](r.threshold, r.windowMinutes)}</p>
                    <p className="text-[13px] text-muted mt-0.5 truncate">
                      {r.channel === 'email' ? 'Emails' : 'Posts to'} {r.target}
                    </p>
                    {r.lastTriggeredAt && <p className="text-[13px] text-muted">Last sent {fmtRelative(r.lastTriggeredAt)}</p>}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <ActionButton action={testAlert.bind(null, projectId, r.id)} className="btn-ghost btn-sm" pendingText="Sending…">Send a test</ActionButton>
                    <ActionButton
                      action={toggleAlert.bind(null, projectId, r.id, !r.enabled)}
                      undo={toggleAlert.bind(null, projectId, r.id, r.enabled)}
                      className="btn-ghost btn-sm"
                      pendingText={r.enabled ? 'Pausing…' : 'Turning on…'}
                    >
                      {r.enabled ? 'Pause' : 'Turn on'}
                    </ActionButton>
                    <ActionButton
                      action={deleteAlert.bind(null, projectId, r.id)}
                      className="btn-danger-quiet btn-sm"
                      pendingText="Deleting…"
                      confirm={{ title: `Delete the alert “${r.name}”?`, body: 'It stops sending right away. Past notifications stay in the log below.', action: 'Delete alert' }}
                    >
                      Delete
                    </ActionButton>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <section className="panel" aria-labelledby="log-h">
            <h2 id="log-h" className="font-bold px-5 pt-5 pb-1">Sent notifications</h2>
            <p className="px-5 pb-3 text-[13px] text-muted">The last 20, including tests and any that failed to deliver.</p>
            {events.length === 0 ? (
              <p className="px-5 pb-5 text-muted">Nothing sent yet.</p>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {events.map((e) => (
                  <li key={e.id} className="px-5 py-3">
                    <div className="flex flex-wrap items-center gap-x-3 text-[13px]">
                      <span className={e.delivered ? 'text-muted' : 'text-danger font-semibold'}>{e.delivered ? 'Delivered' : 'Not delivered'}</span>
                      <span className="text-muted">{ruleName.get(e.ruleId) ?? 'Deleted alert'}</span>
                      <span className="text-muted">{fmtRelative(e.createdAt)}</span>
                    </div>
                    <p className="truncate">{e.message}</p>
                    {e.error && <p className="text-[13px] text-danger truncate">{e.error}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <section className="panel p-5" aria-labelledby="new-h">
          <h2 id="new-h" className="font-bold mb-4">New alert</h2>
          <AlertForm projectId={projectId} defaultEmail={user.email} emailReady={!!env.email.resendKey} />
        </section>
      </div>
    </>
  )
}
