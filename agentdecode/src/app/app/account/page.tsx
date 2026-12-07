import { desc, eq, sql } from 'drizzle-orm'
import { ActionButton } from '@/components/client'
import { PageHeader } from '@/components/ui'
import { getDb } from '@/db'
import { authSessions, memberships, users, workspaces } from '@/db/schema'
import { currentSessionHash, requireUser } from '@/lib/auth'
import { fmtDateTime, fmtRelative } from '@/lib/format'
import { Shell } from '../shell'
import { signOutOtherSessions, signOutSession } from './actions'
import { DeleteAccountForm, NameForm, PasswordForm } from './forms'

export const metadata = { title: 'Account' }

/** "Chrome on Windows" from a user-agent string; good enough to recognize your own devices. */
function device(ua: string | null) {
  if (!ua) return 'Unknown device'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|python|node/i.test(ua) ? 'Script' : 'Browser'
  const os = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : ''
  return os ? `${browser} on ${os}` : browser
}

export default async function AccountPage() {
  const me = await requireUser()
  const db = await getDb()
  const [sessions, row, mine, sole] = await Promise.all([
    db.select().from(authSessions).where(eq(authSessions.userId, me.id)).orderBy(desc(authSessions.lastSeenAt)),
    db.query.users.findFirst({ where: eq(users.id, me.id), columns: { githubId: true, createdAt: true } }),
    currentSessionHash(),
    db
      .select({ name: workspaces.name })
      .from(memberships)
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .where(sql`${memberships.userId} = ${me.id} and (select count(*) from memberships m2 where m2.workspace_id = ${memberships.workspaceId}) = 1`),
  ])
  const others = sessions.filter((s) => s.tokenHash !== mine && s.expiresAt > new Date())

  return (
    <Shell>
      <PageHeader title="Account" description={`Signed in as ${me.email}. Account created ${fmtDateTime(row?.createdAt ?? new Date())}.`} />
      <div className="max-w-3xl space-y-6">
        <section className="panel p-6" aria-labelledby="profile-h">
          <h2 id="profile-h" className="text-[17px] font-bold mb-4">Profile</h2>
          <NameForm name={me.name} />
        </section>

        <section className="panel p-6" aria-labelledby="signin-h">
          <h2 id="signin-h" className="text-[17px] font-bold">Sign-in methods</h2>
          <dl className="mt-3 mb-5 grid grid-cols-[8rem_1fr] gap-y-1.5 text-[15px]">
            <dt className="text-muted">Password</dt>
            <dd>{me.hasPassword ? 'Set' : 'Not set. You sign in with GitHub.'}</dd>
            <dt className="text-muted">GitHub</dt>
            <dd>{row?.githubId ? 'Connected' : 'Not connected'}</dd>
          </dl>
          <PasswordForm hasPassword={me.hasPassword} />
        </section>

        <section className="panel" aria-labelledby="sessions-h">
          <div className="flex flex-wrap items-start justify-between gap-3 p-6 pb-4">
            <div>
              <h2 id="sessions-h" className="text-[17px] font-bold">Signed-in devices</h2>
              <p className="text-[14px] text-muted mt-1">If you don&apos;t recognize a device, sign it out and change your password.</p>
            </div>
            {others.length > 0 && (
              <ActionButton action={signOutOtherSessions} pendingText="Signing out…">
                Sign out all other devices
              </ActionButton>
            )}
          </div>
          <ul className="border-t border-line divide-y divide-line">
            {sessions
              .filter((s) => s.expiresAt > new Date())
              .map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-6 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">
                      {device(s.userAgent)}
                      {s.tokenHash === mine && <span className="ml-2 text-[13px] font-semibold text-ok">This device</span>}
                    </p>
                    <p className="text-[13px] text-muted">
                      Signed in {fmtDateTime(s.createdAt)}, last active {fmtRelative(s.lastSeenAt)}
                      {s.ip && s.ip !== 'local' ? `, from ${s.ip}` : ''}
                    </p>
                  </div>
                  {s.tokenHash !== mine && (
                    <ActionButton action={signOutSession.bind(null, s.id)} className="btn-ghost btn-sm" pendingText="Signing out…">
                      Sign out
                    </ActionButton>
                  )}
                </li>
              ))}
          </ul>
        </section>

        <section className="panel p-6 border-danger/40" aria-labelledby="delete-h">
          <h2 id="delete-h" className="text-[17px] font-bold">Delete account</h2>
          <div className="mt-3">
            <DeleteAccountForm email={me.email} soleWorkspaces={sole.map((s) => s.name)} />
          </div>
        </section>
      </div>
    </Shell>
  )
}
