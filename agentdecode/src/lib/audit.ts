import 'server-only'
import { and, desc, eq, sql } from 'drizzle-orm'
import { getDb } from '@/db'
import { auditEvents, projects, users } from '@/db/schema'
import { log } from './log'

/**
 * The audit log: who changed what in a workspace. Written after the change succeeds. A failure to
 * record never undoes or blocks the change itself; it is logged so it can be noticed.
 */
export type AuditAction =
  | 'project.created'
  | 'project.updated'
  | 'project.deleted'
  | 'key.created'
  | 'key.revoked'
  | 'alert.created'
  | 'alert.enabled'
  | 'alert.paused'
  | 'alert.deleted'
  | 'issue.resolved'
  | 'issue.ignored'
  | 'issue.reopened'
  | 'workspace.renamed'
  | 'member.invited'
  | 'invite.revoked'
  | 'invite.accepted'
  | 'member.removed'
  | 'member.left'
  | 'member.role_changed'
  | 'export.downloaded'

export interface AuditEntry {
  workspaceId: string
  projectId?: string | null
  actorId: string | null
  action: AuditAction
  target?: string
  details?: Record<string, unknown>
}

export async function audit(e: AuditEntry) {
  try {
    const db = await getDb()
    await db.insert(auditEvents).values({
      workspaceId: e.workspaceId,
      projectId: e.projectId ?? null,
      actorId: e.actorId,
      action: e.action,
      target: (e.target ?? '').slice(0, 200),
      details: e.details ?? {},
    })
  } catch (err) {
    log.error('audit.write_failed', { action: e.action, error: err instanceof Error ? err.message : String(err) })
  }
}

const SETTING_LABEL: Record<string, string> = {
  name: 'name',
  retentionDays: 'keep runs (days)',
  autoEval: 'judge model',
  loopThreshold: 'loop threshold',
  costThresholdUsd: 'expensive run ($)',
  slowLlmMs: 'slow call (ms)',
  maxSpans: 'runaway run (steps)',
  dailyRunLimit: 'daily run limit',
  sampleRate: 'kept runs',
}

/** Plain-language line for an audit event, e.g. "revoked the API key “production”". */
export function describeAudit(action: string, target: string, details: Record<string, unknown>): string {
  const q = (s: string) => `“${s}”`
  switch (action as AuditAction) {
    case 'project.created': return `created the project ${q(target)}`
    case 'project.updated': {
      const changed = Array.isArray(details.changed) ? (details.changed as string[]) : []
      const before = (details.before ?? {}) as Record<string, unknown>
      const after = (details.after ?? {}) as Record<string, unknown>
      const parts = changed.map((k) => {
        const label = SETTING_LABEL[k] ?? k
        const fmt = (v: unknown) => (k === 'sampleRate' && typeof v === 'number' ? `${Math.round(v * 100)}%` : typeof v === 'boolean' ? (v ? 'on' : 'off') : typeof v === 'number' ? v.toLocaleString('en-US') : String(v))
        return before[k] != null && after[k] != null ? `${label} ${fmt(before[k])} → ${fmt(after[k])}` : label
      })
      return `changed ${q(target)}${parts.length ? `: ${parts.join(', ')}` : ''}`
    }
    case 'project.deleted': return `deleted the project ${q(target)}`
    case 'key.created': return `created ${details.scope === 'read' ? 'a read' : 'an upload'} API key ${q(target)}`
    case 'key.revoked': return `revoked the API key ${q(target)}`
    case 'alert.created': return `created the alert ${q(target)}`
    case 'alert.enabled': return `turned on the alert ${q(target)}`
    case 'alert.paused': return `paused the alert ${q(target)}`
    case 'alert.deleted': return `deleted the alert ${q(target)}`
    case 'issue.resolved': return `resolved the issue ${q(target)}`
    case 'issue.ignored': return `ignored the issue ${q(target)}`
    case 'issue.reopened': return `reopened the issue ${q(target)}`
    case 'workspace.renamed': return `renamed the workspace to ${q(target)}`
    case 'member.invited': return `invited ${target} as ${String(details.role ?? 'member')}`
    case 'invite.revoked': return `cancelled the invite for ${target}`
    case 'invite.accepted': return `joined the workspace`
    case 'member.removed': return `removed ${target} from the workspace`
    case 'member.left': return `left the workspace`
    case 'member.role_changed': return `made ${target} ${String(details.role ?? '')}`.trim()
    case 'export.downloaded': return `downloaded ${String(details.type ?? 'data')} from ${q(target)} as ${String(details.format ?? 'a file').toUpperCase()}`
    default: return action
  }
}

export async function listAudit(workspaceId: string, limit = 50) {
  const db = await getDb()
  return db
    .select({
      id: auditEvents.id,
      action: auditEvents.action,
      target: auditEvents.target,
      details: auditEvents.details,
      createdAt: auditEvents.createdAt,
      projectId: auditEvents.projectId,
      projectName: projects.name,
      actorName: sql<string | null>`coalesce(nullif(${users.name}, ''), ${users.email})`,
    })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.actorId))
    .leftJoin(projects, eq(projects.id, auditEvents.projectId))
    .where(and(eq(auditEvents.workspaceId, workspaceId)))
    .orderBy(desc(auditEvents.createdAt))
    .limit(limit)
}
