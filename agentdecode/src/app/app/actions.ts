'use server'

import { and, asc, eq, gt, isNull, ne } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { getDb } from '@/db'
import { alertRules, apiKeys, invites, issues, memberships, projects, users, workspaces, type AlertMetric, type IssueStatus, type KeyScope, type ProjectSettings, type Role } from '@/db/schema'
import { aiEnabled } from '@/lib/ai'
import { audit } from '@/lib/audit'
import { requireProject, requireUser, requireWorkspaceRole } from '@/lib/auth'
import { generateApiKey, randomToken, sha256 } from '@/lib/crypto'
import { loadDemoData } from '@/lib/demo'
import { env } from '@/lib/env'
import { DEFAULTS } from '@/lib/detectors'
import { defaultDailyRunLimit, MAX_DAILY_RUN_LIMIT } from '@/lib/ingest/admit'
import { invalidateKeyCache } from '@/lib/ingest/http'
import { isSafeWebhookUrl, sendEmail, sendWebhook } from '@/lib/notify'
import { diagnoseIssue } from '@/lib/processing'
import { limiter } from '@/lib/rate-limit'

export type ActionState = { error?: string; ok?: string; secret?: string } | undefined

function fail(err: unknown): ActionState {
  return { error: err instanceof Error ? err.message : 'Something went wrong' }
}

const uuid = z.string().uuid()

const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, o[k] ?? null]))

async function userLabel(userId: string) {
  const db = await getDb()
  const u = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { name: true, email: true } })
  return u ? u.name || u.email : 'a former member'
}

// ─── Projects ────────────────────────────────────────────────────────────────

export async function createProject(_prev: ActionState, form: FormData): Promise<ActionState> {
  const parsed = z.object({ name: z.string().trim().min(1, 'Name the project').max(80), workspaceId: uuid }).safeParse({ name: form.get('name'), workspaceId: form.get('workspaceId') })
  if (!parsed.success) return { error: parsed.error.issues[0].message }
  let id: string
  try {
    const { user } = await requireWorkspaceRole(parsed.data.workspaceId, ['owner', 'admin', 'member'])
    const db = await getDb()
    const [p] = await db.insert(projects).values({ workspaceId: parsed.data.workspaceId, name: parsed.data.name }).returning({ id: projects.id })
    id = p.id
    await audit({ workspaceId: parsed.data.workspaceId, projectId: id, actorId: user.id, action: 'project.created', target: parsed.data.name })
  } catch (err) {
    return fail(err)
  }
  redirect(`/app/${id}`)
}

export async function updateProject(_prev: ActionState, form: FormData): Promise<ActionState> {
  const projectId = String(form.get('projectId'))
  const { role, project, user } = await requireProject(projectId)
  if (role === 'member') return { error: 'Only workspace admins can change project settings.' }
  const num = (k: string, min: number, max: number) => {
    const v = form.get(k)
    if (v === null || v === '') return undefined
    const n = Number(v)
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${k} must be between ${min} and ${max}`)
    return n
  }
  try {
    const name = z.string().trim().min(1, 'Name the project').max(80).parse(form.get('name'))
    const retentionDays = num('retentionDays', 1, 365) ?? project.retentionDays
    const settings: ProjectSettings = {
      autoEval: form.get('autoEval') === 'on',
      loopThreshold: num('loopThreshold', 2, 50),
      costThresholdUsd: num('costThresholdUsd', 0.001, 1000),
      slowLlmMs: num('slowLlmSec', 1, 600) !== undefined ? num('slowLlmSec', 1, 600)! * 1000 : undefined,
      maxSpans: num('maxSpans', 10, 100_000),
      dailyRunLimit: num('dailyRunLimit', 1, MAX_DAILY_RUN_LIMIT),
      sampleRate: num('samplePercent', 1, 100) !== undefined ? num('samplePercent', 1, 100)! / 100 : undefined,
    }
    if (settings.dailyRunLimit) settings.dailyRunLimit = Math.round(settings.dailyRunLimit)
    if (settings.sampleRate === 1) delete settings.sampleRate
    const db = await getDb()
    await db.update(projects).set({ name, retentionDays: Math.round(retentionDays), settings }).where(eq(projects.id, projectId))
    invalidateKeyCache()
    // Compare what is in effect, so saving an untouched form (defaults written out) records nothing.
    const effective = (s: ProjectSettings) => ({ autoEval: !!s.autoEval, ...DEFAULTS, dailyRunLimit: defaultDailyRunLimit(), sampleRate: 1, ...Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) })
    const before: Record<string, unknown> = { name: project.name, retentionDays: project.retentionDays, ...effective(project.settings) }
    const after: Record<string, unknown> = { name, retentionDays: Math.round(retentionDays), ...effective(settings) }
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => (before[k] ?? null) !== (after[k] ?? null))
    if (changed.length) await audit({ workspaceId: project.workspaceId, projectId, actorId: user.id, action: 'project.updated', target: name, details: { changed, before: pick(before, changed), after: pick(after, changed) } })
  } catch (err) {
    return err instanceof z.ZodError ? { error: err.issues[0].message } : fail(err)
  }
  revalidatePath(`/app/${projectId}`, 'layout')
  return { ok: 'Settings saved.' }
}

export async function deleteProject(_prev: ActionState, form: FormData): Promise<ActionState> {
  const projectId = String(form.get('projectId'))
  const { role, project, user } = await requireProject(projectId)
  if (role === 'member') return { error: 'Only workspace admins can delete projects.' }
  if (String(form.get('confirm') ?? '').trim() !== project.name) return { error: `Type "${project.name}" to confirm.` }
  const db = await getDb()
  await db.delete(projects).where(eq(projects.id, projectId))
  invalidateKeyCache()
  await audit({ workspaceId: project.workspaceId, actorId: user.id, action: 'project.deleted', target: project.name })
  redirect('/app')
}

/**
 * Open (creating if needed) a separate project filled with generated example runs, so people can
 * explore before connecting an agent. Example data never goes into a real project.
 */
export async function openExampleProject(): Promise<ActionState> {
  const user = await requireUser()
  const db = await getDb()
  const [ws] = await db.select({ id: memberships.workspaceId }).from(memberships).where(eq(memberships.userId, user.id)).orderBy(asc(memberships.createdAt)).limit(1)
  if (!ws) return { error: 'You are not in a workspace yet.' }
  let example = await db.query.projects.findFirst({ where: and(eq(projects.workspaceId, ws.id), eq(projects.isExample, true)) })
  if (!example) {
    const rl = limiter('demo', 3, 3 / 3600).take(user.id)
    if (!rl.ok) return { error: 'An example project was created recently. Try again later.' }
    ;[example] = await db.insert(projects).values({ workspaceId: ws.id, name: 'Example: support agent', isExample: true, retentionDays: 365 }).returning()
    await loadDemoData(db, example.id)
  }
  revalidatePath('/app', 'layout')
  redirect(`/app/${example.id}`)
}

export async function deleteExampleProject(projectId: string): Promise<ActionState> {
  const { project, role } = await requireProject(projectId)
  if (!project.isExample) return { error: 'Only example projects can be deleted here.' }
  if (role === 'member') return { error: 'Only workspace admins can delete projects.' }
  const db = await getDb()
  await db.delete(projects).where(eq(projects.id, projectId))
  revalidatePath('/app', 'layout')
  redirect('/app')
}

// ─── API keys ────────────────────────────────────────────────────────────────

export async function createApiKey(_prev: ActionState, form: FormData): Promise<ActionState> {
  const projectId = String(form.get('projectId'))
  const { user, project } = await requireProject(projectId)
  const name = z.string().trim().max(60).parse(form.get('name') ?? '') || 'Default'
  const scope: KeyScope = form.get('scope') === 'read' ? 'read' : 'ingest'
  const { key, prefix, hash } = generateApiKey()
  const db = await getDb()
  await db.insert(apiKeys).values({ projectId, name, prefix, keyHash: hash, scope, createdBy: user.id })
  await audit({ workspaceId: project.workspaceId, projectId, actorId: user.id, action: 'key.created', target: name, details: { scope, prefix } })
  revalidatePath(`/app/${projectId}`, 'layout')
  return { ok: 'Key created. Copy it now: it will not be shown again.', secret: key }
}

export async function revokeApiKey(projectId: string, keyId: string): Promise<ActionState> {
  const { user, project } = await requireProject(projectId)
  const db = await getDb()
  const [k] = await db.update(apiKeys).set({ revokedAt: new Date() }).where(and(eq(apiKeys.id, keyId), eq(apiKeys.projectId, projectId), isNull(apiKeys.revokedAt))).returning({ name: apiKeys.name, prefix: apiKeys.prefix })
  invalidateKeyCache()
  if (k) await audit({ workspaceId: project.workspaceId, projectId, actorId: user.id, action: 'key.revoked', target: k.name, details: { prefix: k.prefix } })
  revalidatePath(`/app/${projectId}/settings`)
  return { ok: 'Key revoked.' }
}

// ─── Issues ──────────────────────────────────────────────────────────────────

export async function setIssueStatus(projectId: string, issueId: string, status: IssueStatus): Promise<ActionState> {
  const { user, project } = await requireProject(projectId)
  if (!['open', 'resolved', 'ignored'].includes(status)) return { error: 'Unknown status' }
  const db = await getDb()
  const [i] = await db.update(issues).set({ status }).where(and(eq(issues.id, issueId), eq(issues.projectId, projectId))).returning({ title: issues.title })
  if (i) await audit({ workspaceId: project.workspaceId, projectId, actorId: user.id, action: status === 'resolved' ? 'issue.resolved' : status === 'ignored' ? 'issue.ignored' : 'issue.reopened', target: i.title, details: { issueId } })
  revalidatePath(`/app/${projectId}/issues`, 'layout')
  return { ok: status === 'resolved' ? 'Issue resolved. It reopens if it happens again.' : status === 'ignored' ? 'Issue ignored.' : 'Issue reopened.' }
}

export async function runDiagnosis(projectId: string, issueId: string): Promise<ActionState> {
  await requireProject(projectId)
  if (!aiEnabled()) return { error: 'AI diagnosis needs an AI provider. Set ANTHROPIC_API_KEY or OPENAI_API_KEY on the server.' }
  const rl = limiter('diagnose', 10, 10 / 600).take(projectId)
  if (!rl.ok) return { error: 'Diagnosis limit reached. Try again in a few minutes.' }
  const db = await getDb()
  const owned = await db.query.issues.findFirst({ where: and(eq(issues.id, issueId), eq(issues.projectId, projectId)), columns: { id: true } })
  if (!owned) return { error: 'Issue not found' }
  try {
    await diagnoseIssue(db, issueId)
  } catch (err) {
    return fail(err)
  }
  revalidatePath(`/app/${projectId}/issues/${issueId}`)
  return { ok: 'Diagnosis ready.' }
}

// ─── Alerts ──────────────────────────────────────────────────────────────────

const METRICS: AlertMetric[] = ['error_rate', 'p95_latency_ms', 'cost_usd', 'new_issue']

export async function createAlert(_prev: ActionState, form: FormData): Promise<ActionState> {
  const projectId = String(form.get('projectId'))
  const { user, project } = await requireProject(projectId)
  const parsed = z
    .object({
      name: z.string().trim().min(1, 'Name the alert').max(80),
      metric: z.enum(METRICS as [AlertMetric, ...AlertMetric[]]),
      threshold: z.coerce.number().min(0, 'Threshold cannot be negative'),
      windowMinutes: z.coerce.number().int().min(5).max(1440),
      channel: z.enum(['email', 'webhook']),
      target: z.string().trim().min(1, 'Add where to send the alert').max(500),
    })
    .safeParse(Object.fromEntries(form))
  if (!parsed.success) return { error: parsed.error.issues[0].message }
  const a = parsed.data
  if (a.channel === 'email' && !z.string().email().safeParse(a.target).success) return { error: 'Enter a valid email address.' }
  if (a.channel === 'webhook' && !isSafeWebhookUrl(a.target)) return { error: 'Webhook must be a public https:// URL.' }
  const threshold = a.metric === 'p95_latency_ms' ? a.threshold * 1000 : a.threshold // form takes seconds
  const db = await getDb()
  await db.insert(alertRules).values({ projectId, name: a.name, metric: a.metric, threshold, windowMinutes: a.windowMinutes, channel: a.channel, target: a.target })
  await audit({ workspaceId: project.workspaceId, projectId, actorId: user.id, action: 'alert.created', target: a.name, details: { metric: a.metric, channel: a.channel } })
  revalidatePath(`/app/${projectId}/alerts`)
  return { ok: 'Alert created.' }
}

export async function toggleAlert(projectId: string, ruleId: string, enabled: boolean): Promise<ActionState> {
  const { user, project } = await requireProject(projectId)
  const db = await getDb()
  const [r] = await db.update(alertRules).set({ enabled }).where(and(eq(alertRules.id, ruleId), eq(alertRules.projectId, projectId))).returning({ name: alertRules.name })
  if (r) await audit({ workspaceId: project.workspaceId, projectId, actorId: user.id, action: enabled ? 'alert.enabled' : 'alert.paused', target: r.name })
  revalidatePath(`/app/${projectId}/alerts`)
  return { ok: enabled ? 'Alert on.' : 'Alert paused.' }
}

export async function deleteAlert(projectId: string, ruleId: string): Promise<ActionState> {
  const { user, project } = await requireProject(projectId)
  const db = await getDb()
  const [r] = await db.delete(alertRules).where(and(eq(alertRules.id, ruleId), eq(alertRules.projectId, projectId))).returning({ name: alertRules.name })
  if (r) await audit({ workspaceId: project.workspaceId, projectId, actorId: user.id, action: 'alert.deleted', target: r.name })
  revalidatePath(`/app/${projectId}/alerts`)
  return { ok: 'Alert deleted.' }
}

export async function testAlert(projectId: string, ruleId: string): Promise<ActionState> {
  const { project } = await requireProject(projectId)
  const rl = limiter('alert-test', 5, 5 / 300).take(projectId)
  if (!rl.ok) return { error: 'Too many test sends. Wait a few minutes.' }
  const db = await getDb()
  const rule = await db.query.alertRules.findFirst({ where: and(eq(alertRules.id, ruleId), eq(alertRules.projectId, projectId)) })
  if (!rule) return { error: 'Alert not found' }
  const subject = `[${project.name}] Test alert: ${rule.name}`
  const body = `This is a test from AgentDecode. Real alerts for "${rule.name}" will arrive here.`
  const res = rule.channel === 'email' ? await sendEmail(rule.target, subject, body) : await sendWebhook(rule.target, `${subject}\n${body}`, { type: 'test', rule: rule.name })
  return res.delivered ? { ok: `Test sent to ${rule.target}.` } : { error: `Could not deliver: ${res.error}` }
}

// ─── Workspace ───────────────────────────────────────────────────────────────

export async function renameWorkspace(_prev: ActionState, form: FormData): Promise<ActionState> {
  const workspaceId = String(form.get('workspaceId'))
  try {
    const { user } = await requireWorkspaceRole(workspaceId, ['owner', 'admin'])
    const name = z.string().trim().min(1, 'Name the workspace').max(80).parse(form.get('name'))
    const db = await getDb()
    await db.update(workspaces).set({ name }).where(eq(workspaces.id, workspaceId))
    await audit({ workspaceId, actorId: user.id, action: 'workspace.renamed', target: name })
  } catch (err) {
    return err instanceof z.ZodError ? { error: err.issues[0].message } : fail(err)
  }
  revalidatePath('/app', 'layout')
  return { ok: 'Workspace renamed.' }
}

export async function inviteMember(_prev: ActionState, form: FormData): Promise<ActionState> {
  const workspaceId = String(form.get('workspaceId'))
  let user
  try {
    ;({ user } = await requireWorkspaceRole(workspaceId, ['owner', 'admin']))
  } catch (err) {
    return fail(err)
  }
  const parsed = z.object({ email: z.string().trim().toLowerCase().email('Enter a valid email address'), role: z.enum(['admin', 'member']) }).safeParse({ email: form.get('email'), role: form.get('role') })
  if (!parsed.success) return { error: parsed.error.issues[0].message }
  const rl = limiter('invite', 20, 20 / 3600).take(workspaceId)
  if (!rl.ok) return { error: 'Invite limit reached. Try again later.' }
  const db = await getDb()
  const ws = await db.query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) })
  const token = randomToken(40)
  await db.insert(invites).values({ workspaceId, email: parsed.data.email, role: parsed.data.role as Role, tokenHash: sha256(token), invitedBy: user.id, expiresAt: new Date(Date.now() + 7 * 86_400_000) })
  await audit({ workspaceId, actorId: user.id, action: 'member.invited', target: parsed.data.email, details: { role: parsed.data.role } })
  const link = `${env.appUrl}/invite/${token}`
  const sent = await sendEmail(parsed.data.email, `${user.name || user.email} invited you to ${ws?.name} on AgentDecode`, `Join ${ws?.name} on AgentDecode to debug your AI agents together.\n\nAccept the invite (valid 7 days):\n${link}`)
  revalidatePath('/app/workspace')
  return { ok: sent.delivered ? `Invite emailed to ${parsed.data.email}.` : `Invite created. Email isn't configured, so share this link:`, secret: sent.delivered ? undefined : link }
}

export async function revokeInvite(workspaceId: string, inviteId: string): Promise<ActionState> {
  const { user } = await requireWorkspaceRole(workspaceId, ['owner', 'admin'])
  const db = await getDb()
  const [inv] = await db.delete(invites).where(and(eq(invites.id, inviteId), eq(invites.workspaceId, workspaceId))).returning({ email: invites.email })
  if (inv) await audit({ workspaceId, actorId: user.id, action: 'invite.revoked', target: inv.email })
  revalidatePath('/app/workspace')
  return { ok: 'Invite revoked.' }
}

export async function removeMember(workspaceId: string, userId: string): Promise<ActionState> {
  const me = await requireUser()
  const db = await getDb()
  try {
    // Members may remove themselves (leave); owners/admins may remove others.
    if (userId !== me.id) await requireWorkspaceRole(workspaceId, ['owner', 'admin'])
    const target = await db.query.memberships.findFirst({ where: and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)) })
    if (!target) return { error: 'Not a member' }
    if (target.role === 'owner') {
      const owners = await db.select().from(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, 'owner'), ne(memberships.userId, userId)))
      if (owners.length === 0) return { error: 'A workspace needs at least one owner. Make someone else an owner first.' }
    }
    await db.delete(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
    await audit({ workspaceId, actorId: me.id, action: userId === me.id ? 'member.left' : 'member.removed', target: await userLabel(userId) })
  } catch (err) {
    return fail(err)
  }
  if (userId === me.id) redirect('/app')
  revalidatePath('/app/workspace')
  return { ok: 'Member removed.' }
}

export async function changeRole(workspaceId: string, userId: string, role: Role): Promise<ActionState> {
  try {
    const { role: myRole } = await requireWorkspaceRole(workspaceId, ['owner', 'admin'])
    if (role === 'owner' && myRole !== 'owner') return { error: 'Only owners can make someone an owner.' }
    const db = await getDb()
    const target = await db.query.memberships.findFirst({ where: and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)) })
    if (!target) return { error: 'Not a member' }
    if (target.role === 'owner' && myRole !== 'owner') return { error: 'Only owners can change an owner.' }
    if (target.role === 'owner' && role !== 'owner') {
      const others = await db.select().from(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, 'owner'), ne(memberships.userId, userId)))
      if (others.length === 0) return { error: 'A workspace needs at least one owner.' }
    }
    await db.update(memberships).set({ role }).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
    await audit({ workspaceId, actorId: (await requireUser()).id, action: 'member.role_changed', target: await userLabel(userId), details: { role, from: target.role } })
  } catch (err) {
    return fail(err)
  }
  revalidatePath('/app/workspace')
  return { ok: 'Role updated.' }
}

export async function acceptInvite(token: string): Promise<ActionState> {
  const user = await requireUser()
  const db = await getDb()
  const invite = await db.query.invites.findFirst({ where: and(eq(invites.tokenHash, sha256(token)), isNull(invites.acceptedAt), gt(invites.expiresAt, new Date())) })
  if (!invite) return { error: 'This invite is invalid, expired, or already used.' }
  if (invite.email.toLowerCase() !== user.email.toLowerCase()) return { error: `This invite was sent to ${invite.email}. Log in with that account to accept it.` }
  await db.transaction(async (tx) => {
    await tx.insert(memberships).values({ workspaceId: invite.workspaceId, userId: user.id, role: invite.role }).onConflictDoNothing()
    await tx.update(invites).set({ acceptedAt: new Date() }).where(eq(invites.id, invite.id))
  })
  await audit({ workspaceId: invite.workspaceId, actorId: user.id, action: 'invite.accepted', target: user.email, details: { role: invite.role } })
  redirect('/app')
}
