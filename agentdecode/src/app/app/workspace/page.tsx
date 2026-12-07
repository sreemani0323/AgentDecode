import { ActionButton } from '@/components/client'
import { PageHeader } from '@/components/ui'
import { requireUser } from '@/lib/auth'
import { fmtRelative } from '@/lib/format'
import { listUserWorkspaces, workspaceMembers } from '@/lib/queries'
import { removeMember, revokeInvite } from '../actions'
import { Shell } from '../shell'
import { InviteForm, RenameForm, RoleSelect } from './forms'

export const metadata = { title: 'Team' }

const ROLE_TEXT = { owner: 'Owner', admin: 'Admin', member: 'Member' } as const

export default async function TeamPage() {
  const me = await requireUser()
  const workspaces = await listUserWorkspaces(me.id)
  const details = await Promise.all(workspaces.map(async (w) => ({ ...w, ...(await workspaceMembers(w.id)) })))

  return (
    <Shell>
      <PageHeader title="Team" description="Everyone in a workspace can see all of its projects. Owners and admins can invite people, change settings and delete projects. Members can view runs and resolve issues." />
      <div className="space-y-8 max-w-3xl">
        {details.map((w) => {
          const admin = w.role === 'owner' || w.role === 'admin'
          return (
            <section key={w.id} className="panel" aria-label={w.name}>
              <div className="p-5 border-b border-line">
                {admin ? <RenameForm workspaceId={w.id} name={w.name} /> : <h2 className="text-[17px] font-bold">{w.name}</h2>}
                <p className="text-[13px] text-muted mt-1.5">You are {w.role === 'admin' ? 'an admin' : `a ${w.role}`} here.</p>
              </div>
              <ul className="divide-y divide-line" aria-label="People">
                {w.members.map((m) => (
                  <li key={m.userId} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold truncate">{m.name || m.email}{m.userId === me.id && <span className="font-normal text-muted"> (you)</span>}</div>
                      <div className="text-[13px] text-muted truncate">{m.email}</div>
                    </div>
                    {admin && m.userId !== me.id ? <RoleSelect workspaceId={w.id} userId={m.userId} role={m.role} canOwn={w.role === 'owner'} /> : <span className="text-[14px] text-muted">{ROLE_TEXT[m.role]}</span>}
                    {(m.userId === me.id ? w.members.length > 1 : admin) && (
                      <ActionButton
                        action={removeMember.bind(null, w.id, m.userId)}
                        className="btn-danger-quiet btn-sm"
                        pendingText={m.userId === me.id ? 'Leaving…' : 'Removing…'}
                        confirm={
                          m.userId === me.id
                            ? { title: `Leave ${w.name}?`, body: 'You lose access to its projects right away. An owner or admin can invite you back.', action: 'Leave workspace' }
                            : { title: `Remove ${m.name || m.email}?`, body: `They lose access to every project in ${w.name} right away. Their past activity stays.`, action: 'Remove' }
                        }
                      >
                        {m.userId === me.id ? 'Leave' : 'Remove'}
                      </ActionButton>
                    )}
                  </li>
                ))}
                {w.pending.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold truncate">{i.email}</div>
                      <div className="text-[13px] text-muted">Invited {fmtRelative(i.createdAt)} as {ROLE_TEXT[i.role].toLowerCase()}. Hasn&rsquo;t joined yet.</div>
                    </div>
                    {admin && <ActionButton action={revokeInvite.bind(null, w.id, i.id)} className="btn-ghost btn-sm" pendingText="Cancelling…">Cancel invite</ActionButton>}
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
