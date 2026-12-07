import { sql } from 'drizzle-orm'
import {
  bigserial,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

const id = () => uuid('id').primaryKey().defaultRandom()
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const ts = (name: string) => timestamp(name, { withTimezone: true })

// ─── Notifications ───────────────────────────────────────────────────────────

export type NotificationKind = 'issue_new' | 'issue_regressed' | 'alert' | 'release_worse' | 'limit_reached' | 'digest'

/** Per-user choices. Every kind is on unless listed in `muted`. */
export interface NotificationPrefs {
  muted?: NotificationKind[]
}

// ─── Identity ────────────────────────────────────────────────────────────────

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    name: text('name').notNull().default(''),
    /** Null for accounts that only sign in with GitHub or Google. */
    passwordHash: text('password_hash'),
    githubId: text('github_id'),
    googleId: text('google_id'),
    /**
     * When the user proved they control `email`: a confirmation link, a password reset link, or a
     * provider that reports the address as verified. Gates linking a provider to this account.
     */
    emailVerifiedAt: ts('email_verified_at'),
    notificationPrefs: jsonb('notification_prefs').$type<NotificationPrefs>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('users_email_idx').on(sql`lower(${t.email})`),
    uniqueIndex('users_github_idx').on(t.githubId),
    uniqueIndex('users_google_idx').on(t.googleId),
  ],
)

/** One-time links that confirm a user's email address. Only a hash of the token is stored. */
export const emailVerifications = pgTable('email_verifications', {
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  createdAt: createdAt(),
})

/** Browser login sessions. The cookie holds a random token; only its SHA-256 is stored. */
export const authSessions = pgTable(
  'auth_sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    /** Public handle for "sign out this device"; the token hash never leaves the server. */
    id: uuid('id').notNull().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: ts('expires_at').notNull(),
    userAgent: text('user_agent'),
    ip: text('ip'),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index('auth_sessions_user_idx').on(t.userId), uniqueIndex('auth_sessions_id_idx').on(t.id)],
)

export const passwordResets = pgTable('password_resets', {
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  createdAt: createdAt(),
})

export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text('name').notNull(),
  createdAt: createdAt(),
})

export type Role = 'owner' | 'admin' | 'member'

export const memberships = pgTable(
  'memberships',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<Role>().notNull().default('member'),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index('memberships_user_idx').on(t.userId)],
)

export const invites = pgTable(
  'invites',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').$type<Role>().notNull().default('member'),
    tokenHash: text('token_hash').notNull(),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: ts('expires_at').notNull(),
    acceptedAt: ts('accepted_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('invites_token_idx').on(t.tokenHash), index('invites_workspace_idx').on(t.workspaceId)],
)

// ─── Projects ────────────────────────────────────────────────────────────────

export interface ProjectSettings {
  /** Run the LLM judge on finished traces (requires an AI provider). */
  autoEval?: boolean
  /** A tool called this many times with identical input inside one trace is a loop. */
  loopThreshold?: number
  /** Traces costing more than this (USD) are flagged. */
  costThresholdUsd?: number
  /** LLM calls slower than this (ms) are flagged. */
  slowLlmMs?: number
  /** Traces with more spans than this are flagged as runaway. */
  maxSpans?: number
  /** New runs accepted per UTC day; more are refused with 429 until midnight UTC. */
  dailyRunLimit?: number
  /** Share of new runs kept, 0–1. Runs with an error are always kept. */
  sampleRate?: number
}

export const projects = pgTable(
  'projects',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    retentionDays: integer('retention_days').notNull().default(30),
    settings: jsonb('settings').$type<ProjectSettings>().notNull().default({}),
    /** Holds generated example data, never real agent runs. Shown with an "Example data" label. */
    isExample: boolean('is_example').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('projects_workspace_idx').on(t.workspaceId)],
)

export type KeyScope = 'ingest' | 'read'

export const apiKeys = pgTable(
  'api_keys',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    keyHash: text('key_hash').notNull(),
    /** 'ingest' keys can only send runs; 'read' keys can only read them through the REST API. */
    scope: text('scope').$type<KeyScope>().notNull().default('ingest'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    lastUsedAt: ts('last_used_at'),
    revokedAt: ts('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('api_keys_hash_idx').on(t.keyHash), index('api_keys_project_idx').on(t.projectId)],
)

/**
 * Uploads per project per UTC day, for the daily run limit and the usage panel. Counted when a
 * batch is admitted, so a write that fails afterwards still counts (errs toward the limit).
 */
export const projectUsage = pgTable(
  'project_usage',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    runs: integer('runs').notNull().default(0),
    spans: integer('spans').notNull().default(0),
    /** New runs refused because the daily limit was reached. */
    limited: integer('limited').notNull().default(0),
    /** New runs left out by sampling. */
    sampledOut: integer('sampled_out').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.day] })],
)

// ─── Telemetry ───────────────────────────────────────────────────────────────

export type TraceStatus = 'running' | 'ok' | 'error'
export type SpanKind = 'agent' | 'llm' | 'tool' | 'retrieval' | 'chain' | 'other'

export const traces = pgTable(
  'traces',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** Client-supplied trace id (W3C 32-hex or any string ≤ 128 chars). */
    traceId: text('trace_id').notNull(),
    name: text('name').notNull().default(''),
    /** Groups traces that belong to one conversation. */
    sessionId: text('session_id'),
    /** The end user of the agent, as identified by the customer. */
    userId: text('user_id'),
    /** The customer's app version or deploy that produced this run (e.g. "1.4.0" or a git sha). */
    release: text('release'),
    status: text('status').$type<TraceStatus>().notNull().default('running'),
    startedAt: ts('started_at').notNull(),
    endedAt: ts('ended_at'),
    durationMs: integer('duration_ms'),
    spanCount: integer('span_count').notNull().default(0),
    errorCount: integer('error_count').notNull().default(0),
    llmCalls: integer('llm_calls').notNull().default(0),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    costUsd: doublePrecision('cost_usd').notNull().default(0),
    input: jsonb('input'),
    output: jsonb('output'),
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    /** Trace-level name/input/output sent explicitly by the client; otherwise derived from the root span. */
    overrides: jsonb('overrides').$type<{ name?: string; input?: unknown; output?: unknown }>().notNull().default({}),
    issueCount: integer('issue_count').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('traces_project_trace_idx').on(t.projectId, t.traceId),
    index('traces_project_started_idx').on(t.projectId, t.startedAt.desc()),
    index('traces_project_session_idx').on(t.projectId, t.sessionId),
    index('traces_project_release_idx').on(t.projectId, t.release, t.startedAt),
  ],
)

export const spans = pgTable(
  'spans',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    tracePk: uuid('trace_pk')
      .notNull()
      .references(() => traces.id, { onDelete: 'cascade' }),
    spanId: text('span_id').notNull(),
    parentSpanId: text('parent_span_id'),
    name: text('name').notNull(),
    kind: text('kind').$type<SpanKind>().notNull().default('other'),
    status: text('status').$type<'ok' | 'error'>().notNull().default('ok'),
    statusMessage: text('status_message'),
    startedAt: ts('started_at').notNull(),
    endedAt: ts('ended_at'),
    durationMs: integer('duration_ms'),
    model: text('model'),
    provider: text('provider'),
    input: jsonb('input'),
    output: jsonb('output'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    costUsd: doublePrecision('cost_usd'),
    attributes: jsonb('attributes').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('spans_trace_span_idx').on(t.tracePk, t.spanId),
    index('spans_project_started_idx').on(t.projectId, t.startedAt.desc()),
  ],
)

export type IssueType = 'exception' | 'tool_loop' | 'runaway' | 'empty_output' | 'truncated' | 'slow_llm' | 'cost_spike' | 'low_score' | 'false_success'
export type IssueStatus = 'open' | 'resolved' | 'ignored'

export interface Diagnosis {
  summary: string
  rootCause: string
  fix: string
  model: string
  generatedAt: string
}

export const issues = pgTable(
  'issues',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    fingerprint: text('fingerprint').notNull(),
    type: text('type').$type<IssueType>().notNull(),
    title: text('title').notNull(),
    detail: text('detail'),
    status: text('status').$type<IssueStatus>().notNull().default('open'),
    occurrences: integer('occurrences').notNull().default(0),
    firstSeenAt: ts('first_seen_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    diagnosis: jsonb('diagnosis').$type<Diagnosis | null>(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('issues_project_fp_idx').on(t.projectId, t.fingerprint),
    index('issues_project_seen_idx').on(t.projectId, t.lastSeenAt.desc()),
  ],
)

export const issueEvents = pgTable(
  'issue_events',
  {
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    tracePk: uuid('trace_pk')
      .notNull()
      .references(() => traces.id, { onDelete: 'cascade' }),
    spanId: text('span_id').notNull().default(''),
    message: text('message'),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.tracePk, t.spanId] }), index('issue_events_trace_idx').on(t.tracePk)],
)

export type ScoreSource = 'api' | 'llm_judge' | 'human'

export const scores = pgTable(
  'scores',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    tracePk: uuid('trace_pk')
      .notNull()
      .references(() => traces.id, { onDelete: 'cascade' }),
    spanId: text('span_id').notNull().default(''),
    name: text('name').notNull(),
    value: doublePrecision('value').notNull(),
    comment: text('comment'),
    source: text('source').$type<ScoreSource>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('scores_unique_idx').on(t.tracePk, t.spanId, t.name, t.source),
    index('scores_project_idx').on(t.projectId, t.createdAt.desc()),
  ],
)

// ─── Alerts ──────────────────────────────────────────────────────────────────

export type AlertMetric = 'error_rate' | 'p95_latency_ms' | 'cost_usd' | 'new_issue'
export type AlertChannel = 'email' | 'webhook'

export const alertRules = pgTable(
  'alert_rules',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    metric: text('metric').$type<AlertMetric>().notNull(),
    threshold: doublePrecision('threshold').notNull().default(0),
    windowMinutes: integer('window_minutes').notNull().default(60),
    channel: text('channel').$type<AlertChannel>().notNull(),
    target: text('target').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    cooldownMinutes: integer('cooldown_minutes').notNull().default(60),
    lastTriggeredAt: ts('last_triggered_at'),
    createdAt: createdAt(),
  },
  (t) => [index('alert_rules_project_idx').on(t.projectId)],
)

export const alertEvents = pgTable(
  'alert_events',
  {
    id: id(),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => alertRules.id, { onDelete: 'cascade' }),
    value: doublePrecision('value').notNull(),
    message: text('message').notNull(),
    delivered: boolean('delivered').notNull().default(false),
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [index('alert_events_rule_idx').on(t.ruleId, t.createdAt.desc())],
)

// ─── Rollups ─────────────────────────────────────────────────────────────────

/**
 * Per-project, per-hour totals that the dashboard charts read instead of scanning every run.
 * Recomputed from `traces` (never incremented), so a recompute is always safe to repeat.
 * `durationHist` counts runs per duration bucket (see ROLLUP_BOUNDS_MS) to estimate percentiles.
 */
export const traceRollups = pgTable(
  'trace_rollups',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    hour: ts('hour').notNull(),
    runs: integer('runs').notNull().default(0),
    errors: integer('errors').notNull().default(0),
    flagged: integer('flagged').notNull().default(0),
    costUsd: doublePrecision('cost_usd').notNull().default(0),
    tokens: doublePrecision('tokens').notNull().default(0),
    durationHist: integer('duration_hist').array().notNull().default(sql`'{}'::int[]`),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.hour] })],
)

// ─── Audit log ───────────────────────────────────────────────────────────────

/** Who changed what in a workspace: keys, members, project settings, alerts. Append-only. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    /** Human-readable name of what was changed, kept even if the thing is deleted later. */
    target: text('target').notNull().default(''),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('audit_events_workspace_idx').on(t.workspaceId, t.createdAt.desc())],
)

// ─── Notifications ───────────────────────────────────────────────────────────

/**
 * The in-app inbox: one row per person per event, so read state is personal. `dedupeKey` makes
 * creating a notification idempotent (a retried job or a repeated 429 can't notify twice).
 */
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<NotificationKind>().notNull(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    /** Path inside the app, e.g. /app/<project>/issues/<id>. */
    link: text('link').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    readAt: ts('read_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('notifications_user_dedupe_idx').on(t.userId, t.dedupeKey),
    index('notifications_user_created_idx').on(t.userId, t.createdAt.desc()),
  ],
)

// ─── Background jobs ─────────────────────────────────────────────────────────

/**
 * A small durable queue. Workers claim with FOR UPDATE SKIP LOCKED.
 * `dedupeKey` collapses bursts (e.g. many ingest batches for one trace → one analysis).
 */
export const jobs = pgTable(
  'jobs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    dedupeKey: text('dedupe_key'),
    runAt: ts('run_at').notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    lockedUntil: ts('locked_until'),
    /** Set when the same dedupe key is enqueued while the job is running: run it once more. */
    rerun: boolean('rerun').notNull().default(false),
    lastError: text('last_error'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('jobs_dedupe_idx').on(t.dedupeKey), index('jobs_run_at_idx').on(t.runAt)],
)
