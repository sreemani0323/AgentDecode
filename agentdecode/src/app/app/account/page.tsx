import { desc, eq, sql } from 'drizzle-orm'
import { ActionButton } from '@/components/client'
import { PageHeader } from '@/components/ui'
import { getDb } from '@/db'
import { authSessions, memberships, users, workspaces } from '@/db/schema'
import { currentSessionHash, requireUser } from '@/lib/auth'
import { env } from '@/lib/env'
import { fmtDateTime, fmtRelative } from '@/lib/format'
import { Shell } from '../shell'
import { disconnectProvider, resendVerification, signOutOtherSessions, signOutSession } from './actions'
import { DeleteAccountForm, NameForm, PasswordForm } from './forms'
import { BrowserNotifications } from '@/components/notify'
import { isMuted, KIND_LABEL, KINDS } from '@/lib/notifications'
import { NotificationPrefsForm } from '../inbox/prefs-form'

export const metadata = { title: 'Account' }

/** "Chrome on Windows" from a user-agent string; good enough to recognize your own devices. */
function device(ua: string | null) {
  if (!ua) return 'Unknown device'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|python|node/i.test(ua) ? 'Script' : 'Browser'
  const os = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : ''
  return os ? `${browser} on ${os}` : browser
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ connected?: string; error?: string }> }) {
  const { connected, error } = await searchParams
  const me = await requireUser()
  const db = await getDb()
  const [sessions, row, mine, sole] = await Promise.all([
    db.select().from(authSessions).where(eq(authSessions.userId, me.id)).orderBy(desc(authSessions.lastSeenAt)),
    db.query.users.findFirst({ where: eq(users.id, me.id), columns: { githubId: true, googleId: true, emailVerifiedAt: true, createdAt: true, notificationPrefs: true } }),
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
          {connected && (
            <p role="status" className="mt-3 rounded-md border border-ok/40 bg-ok/5 px-3 py-2.5 text-[14px] text-ok font-semibold">
              {connected === 'google' ? 'Google' : 'GitHub'} is connected. You can now sign in with it.
            </p>
          )}
          {error === 'oauth_in_use' && (
            <p role="alert" className="mt-3 rounded-md border border-danger/40 bg-danger/5 px-3 py-2.5 text-[14px] text-danger font-semibold">
              That account is already connected to a different AgentDecode account. Sign in with it there and disconnect it first.
            </p>
          )}
          <ul className="mt-3 mb-6 divide-y divide-line border-y border-line">
            <li className="flex flex-wrap items-center gap-3 py-3">
              <span className="w-24 text-muted">Email</span>
              <span className="flex-1 min-w-0">
                {me.email}{' '}
                {row?.emailVerifiedAt ? <span className="text-[13px] font-semibold text-ok">Confirmed</span> : <span className="text-[13px] text-muted">Not confirmed yet</span>}
              </span>
              {!row?.emailVerifiedAt && env.email.resendKey && (
                <ActionButton action={resendVerification} className="btn-secondary btn-sm" pendingText="Sending…">
                  Send confirmation link
                </ActionButton>
              )}
            </li>
            {env.passwordAuth && (
              <li className="flex flex-wrap items-center gap-3 py-3">
                <span className="w-24 text-muted">Password</span>
                <span className="flex-1">{me.hasPassword ? 'Set' : 'Not set'}</span>
              </li>
            )}
            {(['google', 'github'] as const).map((p) => {
              const on = p === 'google' ? !!row?.googleId : !!row?.githubId
              const name = p === 'google' ? 'Google' : 'GitHub'
              if (!on && !env[p].enabled) return null
              return (
                <li key={p} className="flex flex-wrap items-center gap-3 py-3">
                  <span className="w-24 text-muted">{name}</span>
                  <span className="flex-1">{on ? 'Connected' : 'Not connected'}</span>
                  {on ? (
                    <ActionButton
                      action={disconnectProvider.bind(null, p)}
                      className="btn-ghost btn-sm"
                      pendingText="Disconnecting…"
                      confirm={{ title: `Disconnect ${name}?`, body: `You won't be able to sign in with ${name} until you connect it again.`, action: 'Disconnect' }}
                    >
                      Disconnect
                    </ActionButton>
                  ) : (
                    <a href={`/api/auth/${p}`} className="btn-secondary btn-sm">Connect {name}</a>
                  )}
                </li>
              )
            })}
          </ul>
          {env.passwordAuth && (
            <>
              <h3 className="font-bold mb-3">{me.hasPassword ? 'Change password' : 'Set a password'}</h3>
              <PasswordForm hasPassword={me.hasPassword} />
            </>
          )}
        </section>

        <section className="panel p-6" aria-labelledby="notifications-h" id="notifications">
          <h2 id="notifications-h" className="text-[17px] font-bold">Notifications</h2>
          <p className="text-muted mt-1 mb-4 max-w-measure">They arrive in your <a className="link" href="/app/inbox">Inbox</a> for every project in your workspaces. Each person chooses their own.</p>
          <NotificationPrefsForm kinds={KINDS.map((k) => ({ id: k, ...KIND_LABEL[k], on: !isMuted(row?.notificationPrefs, k) }))} />
          <div className="mt-6 border-t border-line pt-5">
            <h3 className="text-[15px] font-bold mb-2">Browser notifications</h3>
            <BrowserNotifications />
          </div>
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
