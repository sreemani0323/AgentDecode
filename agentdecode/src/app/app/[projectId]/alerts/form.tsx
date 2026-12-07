'use client'

import { useActionState, useEffect, useRef, useState } from 'react'
import { FormMessage, Submit } from '@/components/client'
import { createAlert, type ActionState } from '../../actions'

const METRICS = [
  { id: 'new_issue', label: 'New or returning issue', unit: null, def: 0 },
  { id: 'error_rate', label: 'Failure rate', unit: '% of runs', def: 10 },
  { id: 'p95_latency_ms', label: 'p95 run time', unit: 'seconds', def: 30 },
  { id: 'cost_usd', label: 'Spend', unit: 'USD in window', def: 20 },
] as const

export function AlertForm({ projectId, defaultEmail, emailReady }: { projectId: string; defaultEmail: string; emailReady: boolean }) {
  const [state, action] = useActionState<ActionState, FormData>(createAlert, undefined)
  const [metric, setMetric] = useState<(typeof METRICS)[number]['id']>('new_issue')
  const [channel, setChannel] = useState<'email' | 'webhook'>('email')
  const form = useRef<HTMLFormElement>(null)
  const m = METRICS.find((x) => x.id === metric)!
  useEffect(() => {
    if (state?.ok) form.current?.reset()
  }, [state])

  return (
    <form ref={form} action={action} className="space-y-4">
      <input type="hidden" name="projectId" value={projectId} />
      <div>
        <label className="label" htmlFor="a-name">Name</label>
        <input className="input" id="a-name" name="name" required maxLength={80} defaultValue="Agent problems" />
      </div>
      <div>
        <label className="label" htmlFor="a-metric">Alert when</label>
        <select className="input" id="a-metric" name="metric" value={metric} onChange={(e) => setMetric(e.target.value as typeof metric)}>
          {METRICS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </div>
      {m.unit ? (
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="a-threshold">Above</label>
            <input className="input" id="a-threshold" name="threshold" type="number" min={0} step="any" required key={metric} defaultValue={m.def} />
            <p className="hint">{m.unit}</p>
          </div>
          <div>
            <label className="label" htmlFor="a-window">Over</label>
            <select className="input" id="a-window" name="windowMinutes" defaultValue="60">
              <option value="15">15 minutes</option>
              <option value="60">1 hour</option>
              <option value="360">6 hours</option>
              <option value="1440">24 hours</option>
            </select>
          </div>
        </div>
      ) : (
        <>
          <input type="hidden" name="threshold" value="0" />
          <input type="hidden" name="windowMinutes" value="60" />
        </>
      )}
      <fieldset>
        <legend className="label">Send to</legend>
        <div className="flex gap-4 text-sm mb-2">
          {(['email', 'webhook'] as const).map((c) => (
            <label key={c} className="flex items-center gap-1.5">
              <input type="radio" name="channel" value={c} checked={channel === c} onChange={() => setChannel(c)} />
              {c === 'email' ? 'Email' : 'Slack, Discord or webhook'}
            </label>
          ))}
        </div>
        <input
          className="input"
          name="target"
          key={channel}
          type={channel === 'email' ? 'email' : 'url'}
          required
          aria-label={channel === 'email' ? 'Email address' : 'Webhook URL'}
          defaultValue={channel === 'email' ? defaultEmail : ''}
          placeholder={channel === 'email' ? 'you@company.com' : 'https://hooks.slack.com/services/…'}
        />
        {channel === 'email' && !emailReady && <p className="hint text-warn">Email delivery isn&apos;t configured on this server (RESEND_API_KEY). Use a webhook, or ask your admin.</p>}
      </fieldset>
      <FormMessage state={state} />
      <Submit pendingText="Creating…">Create alert</Submit>
    </form>
  )
}
