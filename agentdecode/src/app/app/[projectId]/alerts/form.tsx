'use client'

import { useActionState, useEffect, useRef, useState } from 'react'
import { FormMessage, Submit, useToastOnSuccess } from '@/components/client'
import { createAlert, type ActionState } from '../../actions'

const METRICS = [
  { id: 'new_issue', label: 'A new issue appears, or a resolved one returns', unit: null, def: 0 },
  { id: 'error_rate', label: 'Share of runs that fail is above', unit: 'percent of runs', def: 10 },
  { id: 'p95_latency_ms', label: 'Slowest 5% of runs take longer than', unit: 'seconds', def: 30 },
  { id: 'cost_usd', label: 'Spend is above', unit: 'US dollars', def: 20 },
] as const

export function AlertForm({ projectId, defaultEmail, emailReady }: { projectId: string; defaultEmail: string; emailReady: boolean }) {
  const [state, action] = useActionState<ActionState, FormData>(createAlert, undefined)
  const [metric, setMetric] = useState<(typeof METRICS)[number]['id']>('new_issue')
  const [channel, setChannel] = useState<'email' | 'webhook'>('email')
  const form = useRef<HTMLFormElement>(null)
  const m = METRICS.find((x) => x.id === metric)!
  useToastOnSuccess(state)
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
            <label className="label" htmlFor="a-threshold">Limit</label>
            <input className="input" id="a-threshold" name="threshold" type="number" min={0} step="any" required key={metric} defaultValue={m.def} />
            <p className="hint">{m.unit}</p>
          </div>
          <div>
            <label className="label" htmlFor="a-window">Within</label>
            <select className="input" id="a-window" name="windowMinutes" defaultValue="60">
              <option value="15">15 minutes</option>
              <option value="60">an hour</option>
              <option value="360">6 hours</option>
              <option value="1440">a day</option>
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
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-[14px] mb-2">
          {(['email', 'webhook'] as const).map((c) => (
            <label key={c} className="flex items-center gap-2">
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
        {channel === 'email' && !emailReady && <p className="hint">This server can&apos;t send email yet (RESEND_API_KEY isn&apos;t set). Use a webhook, or ask whoever runs this server.</p>}
        {channel === 'webhook' && <p className="hint">Slack and Discord webhook URLs get a formatted message. Any other URL receives JSON. Private and internal addresses are refused.</p>}
      </fieldset>
      {state?.error && <FormMessage state={state} />}
      <Submit pendingText="Creating…">Create alert</Submit>
    </form>
  )
}
