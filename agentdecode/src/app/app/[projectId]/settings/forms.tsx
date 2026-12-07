'use client'

import { useActionState } from 'react'
import { FormMessage, Submit, useToastOnSuccess } from '@/components/client'
import { deleteProject, updateProject, type ActionState } from '../../actions'

type Values = { name: string; retentionDays: number; autoEval: boolean; loopThreshold: number; costThresholdUsd: number; slowLlmSec: number; maxSpans: number; dailyRunLimit: number; samplePercent: number }

export function ProjectSettingsForm({ projectId, values, canEdit, aiReady }: { projectId: string; values: Values; canEdit: boolean; aiReady: boolean }) {
  const [state, action] = useActionState<ActionState, FormData>(updateProject, undefined)
  useToastOnSuccess(state)
  const num = (name: keyof Values, label: string, hint: string, opts: { min: number; max: number; step?: string }) => (
    <div>
      <label className="label" htmlFor={name}>{label}</label>
      <input className="input" id={name} name={name} type="number" min={opts.min} max={opts.max} step={opts.step ?? '1'} defaultValue={values[name] as number} disabled={!canEdit} />
      <p className="hint">{hint}</p>
    </div>
  )
  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="projectId" value={projectId} />
      <fieldset disabled={!canEdit} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="name">Project name</label>
            <input className="input" id="name" name="name" required maxLength={80} defaultValue={values.name} />
          </div>
          {num('retentionDays', 'Keep runs for (days)', 'Older runs are deleted within the hour.', { min: 1, max: 365 })}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {num('loopThreshold', 'Loop', 'Flag when the same tool is called with the same input this many times in one run.', { min: 2, max: 50 })}
          {num('slowLlmSec', 'Slow call (seconds)', 'Flag a single model call that takes longer than this.', { min: 1, max: 600 })}
          {num('costThresholdUsd', 'Expensive run (US dollars)', 'Flag a run that costs more than this in total.', { min: 0.001, max: 1000, step: 'any' })}
          {num('maxSpans', 'Runaway run (steps)', 'Flag a run with more steps than this.', { min: 10, max: 100000 })}
        </div>
        <div className="grid gap-4 sm:grid-cols-2 border-t border-line pt-5">
          {num('dailyRunLimit', 'Daily run limit', 'New runs accepted per day (UTC). Over the limit, uploads get “429, retry after midnight UTC” and the SDKs drop them quietly.', { min: 1, max: 1000000 })}
          {num('samplePercent', 'Keep this % of runs', 'Lower it to store a sample of busy traffic. Runs with an error are always kept.', { min: 1, max: 100 })}
        </div>
        <label className="flex items-start gap-2.5">
          <input type="checkbox" name="autoEval" defaultChecked={values.autoEval} className="mt-1" />
          <span>
            <span className="font-semibold">Grade every finished run with a judge model</span>
            <span className="block text-[13px] text-muted mt-0.5 max-w-measure">
              A model reads each run and scores whether the agent did what was asked. Low scores become &ldquo;Low quality&rdquo; issues. Each run is sent to the AI provider configured on this server and uses its tokens.
              {!aiReady && ' No AI provider is configured on this server, so this does nothing yet.'}
            </span>
          </span>
        </label>
      </fieldset>
      {state?.error && <FormMessage state={state} />}
      {canEdit ? <Submit pendingText="Saving…">Save settings</Submit> : <p className="text-[14px] text-muted">Only workspace owners and admins can change these.</p>}
    </form>
  )
}

export function DeleteProjectForm({ projectId, name }: { projectId: string; name: string }) {
  const [state, action] = useActionState<ActionState, FormData>(deleteProject, undefined)
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <div className="min-w-[220px] flex-1">
        <label className="label" htmlFor="confirm">To confirm, type the project name: <span className="font-mono font-normal">{name}</span></label>
        <input className="input" id="confirm" name="confirm" autoComplete="off" spellCheck={false} />
      </div>
      <Submit className="btn-danger" pendingText="Deleting…">Delete project</Submit>
      <div className="w-full"><FormMessage state={state} /></div>
    </form>
  )
}
