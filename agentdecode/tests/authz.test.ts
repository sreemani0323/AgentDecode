/**
 * Authentication and authorization, end to end against a real (in-memory) Postgres.
 * Server actions run for real; only the request context (cookies, headers) is simulated.
 */
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

process.env.DATABASE_URL = 'pglite://memory'

import { testRequest } from './stubs/next-headers'

const jar = testRequest.jar

const { getDb, closeDb } = await import('@/db')
const S = await import('@/db/schema')
const auth = await import('@/lib/auth')
const authActions = await import('@/app/(auth)/actions')
const app = await import('@/app/app/actions')
const account = await import('@/app/app/account/actions')
const { authenticate, invalidateKeyCache } = await import('@/lib/ingest/http')
const { passwordSchema } = await import('@/lib/password')
const { isPublicIp } = await import('@/lib/notify')
const oauth = await import('@/lib/oauth')
const verification = await import('@/lib/email-verification')
const { sha256 } = await import('@/lib/crypto')

type DB = Awaited<ReturnType<typeof getDb>>
let db: DB

const form = (o: Record<string, string>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(o)) f.set(k, v)
  return f
}
/** Run a server action and return where it redirected (actions redirect on success). */
async function redirectOf(p: Promise<unknown>) {
  try {
    await p
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('redirect:')) return e.message.slice('redirect:'.length)
    throw e
  }
  return null
}
let n = 0
async function signUp(name: string) {
  jar.clear()
  testRequest.ip = `10.0.${++n}.1` // separate rate-limit buckets per test user
  const email = `${name.toLowerCase()}@example.test`
  const to = await redirectOf(authActions.signup(undefined, form({ name, email, password: 'correct horse battery staple' })))
  expect(to).toBe('/app')
  const user = (await db.query.users.findFirst({ where: eq(S.users.email, email) }))!
  const [m] = await db.select().from(S.memberships).where(eq(S.memberships.userId, user.id))
  const [project] = await db.select().from(S.projects).where(eq(S.projects.workspaceId, m.workspaceId))
  return { user, email, workspaceId: m.workspaceId, projectId: project.id, cookie: jar.get(auth.SESSION_COOKIE)! }
}
const as = (u: { cookie: string }) => {
  jar.clear()
  jar.set(auth.SESSION_COOKIE, u.cookie)
}

beforeAll(async () => {
  db = await getDb()
})
afterAll(() => closeDb())
beforeEach(() => jar.clear())

describe('sessions', () => {
  it('signs up, stores only a hash of the session token, and signs out server-side', async () => {
    const a = await signUp('Ada')
    expect(a.cookie).toMatch(/^[A-Za-z0-9]{48}$/)
    const rows = await db.select().from(S.authSessions).where(eq(S.authSessions.userId, a.user.id))
    expect(rows).toHaveLength(1)
    expect(rows[0].tokenHash).not.toBe(a.cookie)
    expect(rows[0].userAgent).toContain('Chrome')
    expect(a.user.passwordHash).toMatch(/^scrypt\$/)

    as(a)
    expect((await auth.getUser())?.email).toBe(a.email)
    await redirectOf(authActions.logout())
    jar.set(auth.SESSION_COOKIE, a.cookie) // a copied cookie must not work after sign-out
    expect(await auth.getUser()).toBeNull()
  })

  it('rejects expired sessions and unknown tokens', async () => {
    const a = await signUp('Bob')
    await db.update(S.authSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(S.authSessions.userId, a.user.id))
    as(a)
    expect(await auth.getUser()).toBeNull()
    jar.set(auth.SESSION_COOKIE, 'x'.repeat(48))
    expect(await auth.getUser()).toBeNull()
  })

  it('gives the same error for a wrong password and an unknown email', async () => {
    const a = await signUp('Cleo')
    jar.clear()
    const wrong = await authActions.login(undefined, form({ email: a.email, password: 'not the password' }))
    const unknown = await authActions.login(undefined, form({ email: 'nobody@example.test', password: 'whatever123' }))
    expect(wrong?.error).toBe('Email or password is incorrect.')
    expect(unknown?.error).toBe(wrong?.error)
    expect(await redirectOf(authActions.login(undefined, form({ email: a.email.toUpperCase(), password: 'correct horse battery staple' })))).toBe('/app')
  })

  it('locks out password guessing after 10 attempts', async () => {
    const a = await signUp('Dan')
    jar.clear()
    for (let i = 0; i < 10; i++) await authActions.login(undefined, form({ email: a.email, password: `guess-${i}` }))
    const r = await authActions.login(undefined, form({ email: a.email, password: 'correct horse battery staple' }))
    expect(r?.error).toMatch(/Too many attempts/)
  })

  it('changing the password signs out every other device', async () => {
    const a = await signUp('Eve')
    const first = a.cookie
    jar.clear()
    await redirectOf(authActions.login(undefined, form({ email: a.email, password: 'correct horse battery staple' })))
    const second = jar.get(auth.SESSION_COOKIE)!
    expect(await account.changePassword(undefined, form({ current: 'wrong', password: 'a brand new passphrase' }))).toEqual({ error: 'Your current password is incorrect.' })
    const r = await account.changePassword(undefined, form({ current: 'correct horse battery staple', password: 'a brand new passphrase' }))
    expect(r?.ok).toMatch(/Other devices were signed out/)
    jar.set(auth.SESSION_COOKIE, second)
    expect(await auth.getUser()).not.toBeNull() // this device stays signed in
    jar.set(auth.SESSION_COOKIE, first)
    expect(await auth.getUser()).toBeNull()
  })
})

describe('password rules', () => {
  it('requires 10+ characters and refuses common passwords', () => {
    expect(passwordSchema.safeParse('short').success).toBe(false)
    expect(passwordSchema.safeParse('password123').success).toBe(false)
    expect(passwordSchema.safeParse('aaaaaaaaaaaa').success).toBe(false)
    expect(passwordSchema.safeParse('violet tram ladder').success).toBe(true)
  })
})

describe('workspace isolation', () => {
  it('hides other workspaces’ projects and refuses actions on them', async () => {
    const owner = await signUp('Fay')
    const outsider = await signUp('Gus')
    const [issue] = await db
      .insert(S.issues)
      .values({ projectId: owner.projectId, fingerprint: 'f1', type: 'exception', title: 't', detail: 'd', firstSeenAt: new Date(), lastSeenAt: new Date() })
      .returning()

    as(owner)
    expect((await auth.requireProject(owner.projectId)).role).toBe('owner')

    as(outsider)
    await expect(auth.requireProject(owner.projectId)).rejects.toThrow('not found')
    await expect(app.setIssueStatus(owner.projectId, issue.id, 'resolved')).rejects.toThrow('not found')
    await expect(app.createApiKey(undefined, form({ projectId: owner.projectId, name: 'steal' }))).rejects.toThrow('not found')
    await expect(app.revokeApiKey(owner.projectId, issue.id)).rejects.toThrow('not found')
    // Passing your own project id with someone else's issue id changes nothing.
    await app.setIssueStatus(outsider.projectId, issue.id, 'ignored')
    expect((await db.query.issues.findFirst({ where: eq(S.issues.id, issue.id) }))?.status).toBe('open')
    expect(await app.inviteMember(undefined, form({ workspaceId: owner.workspaceId, email: 'x@example.test', role: 'admin' }))).toHaveProperty('error')

    jar.clear()
    await expect(redirectOf(auth.requireProject(owner.projectId))).resolves.toBe('/login')
  })

  it('enforces roles inside a workspace', async () => {
    const owner = await signUp('Hal')
    const member = await signUp('Ivy')
    await db.insert(S.memberships).values({ workspaceId: owner.workspaceId, userId: member.user.id, role: 'member' })

    as(member)
    expect((await auth.requireProject(owner.projectId)).role).toBe('member')
    expect(await app.inviteMember(undefined, form({ workspaceId: owner.workspaceId, email: 'x@example.test', role: 'member' }))).toHaveProperty('error')
    expect(await app.changeRole(owner.workspaceId, member.user.id, 'owner')).toHaveProperty('error')
    expect(await app.deleteProject(undefined, form({ projectId: owner.projectId, confirm: 'My agent' }))).toEqual({ error: 'Only workspace admins can delete projects.' })

    as(owner)
    expect(await app.removeMember(owner.workspaceId, owner.user.id)).toEqual({ error: 'A workspace needs at least one owner. Make someone else an owner first.' })
  })
})

describe('API keys', () => {
  it('authenticates only live keys, scoped to their project', async () => {
    const a = await signUp('Jo')
    as(a)
    const created = await app.createApiKey(undefined, form({ projectId: a.projectId, name: 'ci' }))
    const key = created!.secret!
    const stored = await db.query.apiKeys.findFirst({ where: eq(S.apiKeys.projectId, a.projectId) })
    expect(stored?.keyHash).not.toContain(key)

    const req = (k: string) => new Request('http://x/api/v1/traces', { method: 'POST', headers: { authorization: `Bearer ${k}` } })
    expect(await authenticate(req(key))).toMatchObject({ projectId: a.projectId })
    expect(await authenticate(req('adk_' + 'z'.repeat(40)))).toBeInstanceOf(Response)
    expect(((await authenticate(req('nope'))) as Response).status).toBe(401)

    await app.revokeApiKey(a.projectId, stored!.id)
    invalidateKeyCache()
    expect(((await authenticate(req(key))) as Response).status).toBe(401)
  })
})

describe('account deletion', () => {
  it('deletes sole workspaces with their data and keeps shared ones', async () => {
    const leaver = await signUp('Kim')
    const stayer = await signUp('Lou')
    await db.insert(S.memberships).values({ workspaceId: stayer.workspaceId, userId: leaver.user.id, role: 'member' })

    as(leaver)
    expect(await account.deleteAccount(undefined, form({ confirm: 'wrong@example.test' }))).toHaveProperty('error')
    expect(await redirectOf(account.deleteAccount(undefined, form({ confirm: leaver.email })))).toBe('/?deleted=1')

    expect(await db.query.users.findFirst({ where: eq(S.users.id, leaver.user.id) })).toBeUndefined()
    expect(await db.query.workspaces.findFirst({ where: eq(S.workspaces.id, leaver.workspaceId) })).toBeUndefined()
    expect(await db.query.projects.findFirst({ where: eq(S.projects.id, leaver.projectId) })).toBeUndefined()
    expect(await db.query.workspaces.findFirst({ where: eq(S.workspaces.id, stayer.workspaceId) })).toBeDefined()
    expect(await db.select().from(S.memberships).where(and(eq(S.memberships.workspaceId, stayer.workspaceId), eq(S.memberships.userId, leaver.user.id)))).toHaveLength(0)
  })
})

describe('webhook targets', () => {
  it('treats private, loopback and link-local addresses as not public', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1']) expect(isPublicIp(a)).toBe(false)
    for (const a of ['8.8.8.8', '140.82.112.3', '2606:4700::1111']) expect(isPublicIp(a)).toBe(true)
  })
})

describe('sign-in with Google or GitHub', () => {
  const google = (email: string | null, id = `g-${++n}`) => ({ providerId: id, email, name: 'Someone' })

  it('removes a squatter: an unconfirmed account loses its password and sessions when the real owner signs in', async () => {
    // Someone signs up first with an address they don't own...
    const squatter = await signUp('Mallory')
    expect(squatter.user.emailVerifiedAt).toBeNull()
    // ...then the address's owner signs in with Google, which verified it.
    const r = await oauth.signInWithProvider(db, 'google', google(squatter.email))
    expect(r).toEqual({ userId: squatter.user.id, created: false })
    const after = (await db.query.users.findFirst({ where: eq(S.users.id, squatter.user.id) }))!
    expect(after.passwordHash).toBeNull()
    expect(after.googleId).toBeTruthy()
    expect(after.emailVerifiedAt).not.toBeNull()
    as(squatter)
    expect(await auth.getUser()).toBeNull() // the squatter's session is gone
  })

  it('keeps the password and sessions of an account whose email was already confirmed', async () => {
    const a = await signUp('Nia')
    await db.update(S.users).set({ emailVerifiedAt: new Date() }).where(eq(S.users.id, a.user.id))
    await oauth.signInWithProvider(db, 'github', google(a.email))
    const after = (await db.query.users.findFirst({ where: eq(S.users.id, a.user.id) }))!
    expect(after.passwordHash).toMatch(/^scrypt\$/)
    expect(after.githubId).toBeTruthy()
    as(a)
    expect(await auth.getUser()).not.toBeNull()
  })

  it('creates a confirmed account for a new address, and signs the same provider account back in', async () => {
    const profile = google('new-person@example.test')
    const r = await oauth.signInWithProvider(db, 'google', profile)
    expect(r).toMatchObject({ created: true })
    const u = (await db.query.users.findFirst({ where: eq(S.users.googleId, profile.providerId) }))!
    expect(u.emailVerifiedAt).not.toBeNull()
    expect(u.passwordHash).toBeNull()
    expect(await oauth.signInWithProvider(db, 'google', { ...profile, email: 'changed@example.test' })).toEqual({ userId: u.id, created: false })
  })

  it('refuses unverified provider emails and closed sign-ups', async () => {
    expect(await oauth.signInWithProvider(db, 'google', google(null))).toEqual({ error: 'email' })
    expect(await oauth.signInWithProvider(db, 'google', google('closed@example.test'), false)).toEqual({ error: 'signups_closed' })
  })

  it('connects a provider to the signed-in account, but not one that belongs to someone else', async () => {
    const a = await signUp('Oz')
    const b = await signUp('Pia')
    const profile = google('oz-other@example.test')
    expect(await oauth.linkProvider(db, 'google', profile, a.user.id)).toEqual({ ok: true })
    expect(await oauth.linkProvider(db, 'google', profile, b.user.id)).toEqual({ error: 'in_use' })
    // A different address at the provider doesn't confirm this account's address.
    expect((await db.query.users.findFirst({ where: eq(S.users.id, a.user.id) }))?.emailVerifiedAt).toBeNull()
  })

  it('will not disconnect the only way to sign in', async () => {
    const profile = google('only-google@example.test')
    const r = (await oauth.signInWithProvider(db, 'google', profile)) as { userId: string }
    jar.clear()
    await auth.createSession(r.userId)
    expect(await account.disconnectProvider('google')).toHaveProperty('error')
  })
})

describe('invites and sign-in settings', () => {
  it('lets an invited address create an account while sign-ups are closed, and nobody else', async () => {
    const owner = await signUp('Rae')
    const token = 'invitetoken' + n
    await db.insert(S.invites).values({ workspaceId: owner.workspaceId, email: 'Invited@Example.test', role: 'member', tokenHash: sha256(token), invitedBy: owner.user.id, expiresAt: new Date(Date.now() + 60_000) })
    expect(await oauth.inviteAllowsSignup(db, `/invite/${token}`, 'invited@example.test')).toBe(true)
    expect(await oauth.inviteAllowsSignup(db, `/invite/${token}`, 'someone-else@example.test')).toBe(false)
    expect(await oauth.inviteAllowsSignup(db, '/app', 'invited@example.test')).toBe(false)
    expect(await oauth.inviteAllowsSignup(db, '/invite/wrong', 'invited@example.test')).toBe(false)
  })

  it('turns password sign-in off when Google or GitHub is set up and email is not', async () => {
    const { env } = await import('@/lib/env')
    const saved = { ...process.env }
    try {
      delete process.env.RESEND_API_KEY
      delete process.env.PASSWORD_LOGIN
      delete process.env.GOOGLE_CLIENT_ID
      delete process.env.GITHUB_CLIENT_ID
      expect(env.passwordAuth).toBe(true) // nothing else configured: passwords must stay on
      process.env.GOOGLE_CLIENT_ID = 'x'
      process.env.GOOGLE_CLIENT_SECRET = 'y'
      expect(env.passwordAuth).toBe(false)
      expect((await authActions.login(undefined, form({ email: 'a@example.test', password: 'whatever123' })))?.error).toMatch(/turned off/)
      process.env.PASSWORD_LOGIN = 'true'
      expect(env.passwordAuth).toBe(true)
    } finally {
      process.env = saved
    }
  })
})

describe('email confirmation', () => {
  it('confirms once, then the link stops working', async () => {
    const a = await signUp('Quin')
    const token = 'confirm-' + a.user.id
    await db.insert(S.emailVerifications).values({ tokenHash: sha256(token), userId: a.user.id, expiresAt: new Date(Date.now() + 60_000) })
    expect(await verification.confirmVerification(db, token)).toBe(a.user.id)
    expect((await db.query.users.findFirst({ where: eq(S.users.id, a.user.id) }))?.emailVerifiedAt).not.toBeNull()
    expect(await verification.confirmVerification(db, token)).toBeNull()
    expect(await verification.confirmVerification(db, 'unknown')).toBeNull()
  })
})
