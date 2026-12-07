import { ActionButton } from '@/components/client'
import { PageHeader } from '@/components/ui'
import { requireUser } from '@/lib/auth'
import { fmtRelative } from '@/lib/format'
import { listUserWorkspaces, workspaceMembers } from '@/lib/queries'
import { removeMember, revokeInvite } from '../actions'
import { Shell } from '../shell'
import { InviteForm, RenameForm, RoleSelect } from './forms'

export const metadata = { title: 'Workspace' }

export default async function WorkspacePage() {
  const me = await requireUser()
  const workspaces = await listUserWorkspaces(me.id)
  const details = await Promise.all(workspaces.map(async (w) => ({ ...w, ...(await workspaceMembers(w.id)) })))

  return (
    <Shell>
      <PageHeader title="Workspace and team" description="Everyone in a workspace can see all of its projects. Owners and admins can invite people and change settings." />
      <div className="space-y-8 max-w-3xl">
        {details.map((w) => {
          const admin = w.role === 'owner' || w.role === 'admin'
          return (
            <section key={w.id} className="panel" aria-label={w.name}>
              <div className="p-5 border-b border-line">
                {admin ? <RenameForm workspaceId={w.id} name={w.name} /> : <h2 className="font-medium">{w.name}</h2>}
                <p className="text-xs text-muted mt-1">Your role: {w.role}</p>
              </div>
              <ul className="divide-y divide-line">
                {w.members.map((m) => (
                  <li key={m.userId} className="flex flex-wrap items-center gap-3 px-5 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm truncate">{m.name || m.email}{m.userId === me.id && <span className="text-faint"> (you)</span>}</div>
                      <div className="text-xs text-muted truncate">{m.email}</div>
                    </div>
                    {admin && m.userId !== me.id ? <RoleSelect workspaceId={w.id} userId={m.userId} role={m.role} canOwn={w.role === 'owner'} /> : <span className="text-xs text-muted capitalize">{m.role}</span>}
                    {(m.userId === me.id ? w.members.length > 1 : admin) && (
                      <ActionButton
                        action={removeMember.bind(null, w.id, m.userId)}
                        className="btn-ghost text-err h-7"
                        confirm={m.userId === me.id ? `Leave ${w.name}?` : `Remove ${m.email} from ${w.name}?`}
                      >
                        {m.userId === me.id ? 'Leave' : 'Remove'}
                      </ActionButton>
                    )}
                  </li>
                ))}
                {w.pending.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm truncate">{i.email}</div>
                      <div className="text-xs text-muted">Invited {fmtRelative(i.createdAt)} as {i.role}, pending</div>
                    </div>
                    {admin && <ActionButton action={revokeInvite.bind(null, w.id, i.id)} className="btn-ghost h-7" showResult={false}>Revoke invite</ActionButton>}
                  </li>
                ))}
              </ul>
              {admin && (
                <div className="p-5 border-t border-line">
                  <InviteForm workspaceId={w.id} />
                </div>
              )}
            </section>
          )
        })}
      </div>
    </Shell>
  )
}
