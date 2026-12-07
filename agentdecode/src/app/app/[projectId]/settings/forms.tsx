'use client'

import { useActionState } from 'react'
import { FormMessage, Submit } from '@/components/client'
import { deleteProject, updateProject, type ActionState } from '../../actions'

type Values = { name: string; retentionDays: number; autoEval: boolean; loopThreshold: number; costThresholdUsd: number; slowLlmSec: number; maxSpans: number }

export function ProjectSettingsForm({ projectId, values, canEdit, aiReady }: { projectId: string; values: Values; canEdit: boolean; aiReady: boolean }) {
  const [state, action] = useActionState<ActionState, FormData>(updateProject, undefined)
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
          {num('retentionDays', 'Keep traces for', 'Days. Older traces are deleted hourly.', { min: 1, max: 365 })}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {num('loopThreshold', 'Loop after', 'Identical tool calls in one run.', { min: 2, max: 50 })}
          {num('slowLlmSec', 'Slow LLM call', 'Seconds.', { min: 1, max: 600 })}
          {num('costThresholdUsd', 'Expensive run', 'USD per run.', { min: 0.001, max: 1000, step: 'any' })}
          {num('maxSpans', 'Runaway run', 'Steps per run.', { min: 10, max: 100000 })}
        </div>
        <label className="flex items-start gap-2.5">
          <input type="checkbox" name="autoEval" defaultChecked={values.autoEval} className="mt-1" />
          <span>
            <span className="text-sm font-medium">Grade every finished run with an LLM judge</span>
            <span className="block text-xs text-muted mt-0.5">
              Scores whether the agent accomplished the request. Low-scoring runs become &ldquo;Low quality&rdquo; issues. Uses your AI provider&apos;s tokens.
              {!aiReady && ' AI provider not configured on this server, so this has no effect yet.'}
            </span>
          </span>
        </label>
      </fieldset>
      <FormMessage state={state} />
      {canEdit ? <Submit pendingText="Saving…">Save settings</Submit> : <p className="text-xs text-muted">Only workspace admins can change these.</p>}
    </form>
  )
}

export function DeleteProjectForm({ projectId, name }: { projectId: string; name: string }) {
  const [state, action] = useActionState<ActionState, FormData>(deleteProject, undefined)
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <div className="min-w-[220px] flex-1">
        <label className="label" htmlFor="confirm">Type <span className="font-mono">{name}</span> to confirm</label>
        <input className="input" id="confirm" name="confirm" autoComplete="off" />
      </div>
      <Submit className="btn-danger" pendingText="Deleting…">Delete project</Submit>
      <div className="w-full"><FormMessage state={state} /></div>
    </form>
  )
}
