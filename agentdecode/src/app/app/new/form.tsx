'use client'

import { useActionState } from 'react'
import { FormMessage, Submit } from '@/components/client'
import { createProject, type ActionState } from '../actions'

export function NewProjectForm({ workspaces }: { workspaces: { id: string; name: string }[] }) {
  const [state, action] = useActionState<ActionState, FormData>(createProject, undefined)
  return (
    <form action={action} className="space-y-4">
      <div>
        <label className="label" htmlFor="name">Project name</label>
        <input className="input" id="name" name="name" required maxLength={80} autoFocus placeholder="Support bot (production)" />
      </div>
      {workspaces.length > 1 ? (
        <div>
          <label className="label" htmlFor="workspaceId">Workspace</label>
          <select className="input" id="workspaceId" name="workspaceId">
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>{w.name}</option>
            ))}
          </select>
        </div>
      ) : (
        <input type="hidden" name="workspaceId" value={workspaces[0]?.id} />
      )}
      {state?.error && <FormMessage state={state} />}
      <Submit pendingText="Creating…">Create project</Submit>
    </form>
  )
}
