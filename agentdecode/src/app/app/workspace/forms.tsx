'use client'

import { useActionState, useTransition } from 'react'
import type { Role } from '@/db/schema'
import { CopyButton, FormMessage, Submit } from '@/components/client'
import { changeRole, inviteMember, renameWorkspace, type ActionState } from '../actions'

export function RenameForm({ workspaceId, name }: { workspaceId: string; name: string }) {
  const [state, action] = useActionState<ActionState, FormData>(renameWorkspace, undefined)
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <div className="flex-1 min-w-[200px]">
        <label className="label" htmlFor={`ws-${workspaceId}`}>Workspace name</label>
        <input className="input" id={`ws-${workspaceId}`} name="name" defaultValue={name} maxLength={80} required />
      </div>
      <Submit className="btn-secondary" pendingText="Saving…">Rename</Submit>
      <div className="w-full"><FormMessage state={state} /></div>
    </form>
  )
}

export function InviteForm({ workspaceId }: { workspaceId: string }) {
  const [state, action] = useActionState<ActionState, FormData>(inviteMember, undefined)
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex-1 min-w-[220px]">
          <label className="label" htmlFor={`inv-${workspaceId}`}>Invite by email</label>
          <input className="input" id={`inv-${workspaceId}`} name="email" type="email" required placeholder="teammate@company.com" />
        </div>
        <select className="input w-auto" name="role" aria-label="Role" defaultValue="member">
          <option value="member">Member</option>
          <option value="admin">Admin</option>
        </select>
        <Submit pendingText="Inviting…">Send invite</Submit>
      </div>
      <FormMessage state={state} />
      {state?.secret && (
        <div className="flex items-center gap-2">
          <code className="flex-1 min-w-0 truncate rounded border border-line bg-sunk px-2 py-1.5 font-mono text-xs select-all">{state.secret}</code>
          <CopyButton value={state.secret} />
        </div>
      )}
    </form>
  )
}

export function RoleSelect({ workspaceId, userId, role, canOwn }: { workspaceId: string; userId: string; role: Role; canOwn: boolean }) {
  const [pending, start] = useTransition()
  return (
    <select
      className="input w-auto h-8"
      aria-label="Role"
      defaultValue={role}
      disabled={pending || (role === 'owner' && !canOwn)}
      onChange={(e) => {
        const next = e.target.value as Role
        start(async () => {
          const r = await changeRole(workspaceId, userId, next)
          if (r?.error) {
            alert(r.error)
            e.target.value = role
          }
        })
      }}
    >
      <option value="member">Member</option>
      <option value="admin">Admin</option>
      {(canOwn || role === 'owner') && <option value="owner">Owner</option>}
    </select>
  )
}
