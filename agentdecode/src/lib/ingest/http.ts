import 'server-only'
import { and, eq, isNull } from 'drizzle-orm'
import { after, NextResponse } from 'next/server'
import { gunzipSync, inflateSync } from 'node:zlib'
import { getDb } from '@/db'
import { apiKeys, projects, type KeyScope } from '@/db/schema'
import { API_KEY_PREFIX, sha256 } from '../crypto'
import { log } from '../log'
import { limiter } from '../rate-limit'
import { admitBatch, policyFor, type Admission, type AdmissionPolicy } from './admit'
import { LIMITS, type NormalizedBatch } from './types'
import { writeBatch } from './write'
import { notifySafely } from '../notifications'
import { utcDay } from './admit'

export function apiError(status: number, error: string, headers?: Record<string, string>) {
  return NextResponse.json({ error }, { status, headers })
}

type KeyInfo = { projectId: string; keyId: string; scope: KeyScope; policy: AdmissionPolicy; cachedAt: number }
export type Authed = { projectId: string; keyId: string; scope: KeyScope; policy: AdmissionPolicy }
const g = globalThis as unknown as { __adKeyCache?: Map<string, KeyInfo | null>; __adKeyTouched?: Map<string, number> }
const keyCache = (g.__adKeyCache ??= new Map())
const keyTouched = (g.__adKeyTouched ??= new Map())
const KEY_CACHE_MS = 30_000

export function invalidateKeyCache() {
  keyCache.clear()
}

function extractKey(req: Request): string | null {
  const auth = req.headers.get('authorization')
  if (auth?.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim()
  return req.headers.get('x-api-key')?.trim() || null
}

/**
 * Resolve the project for an API key and check it may do `need`. Cached briefly: revocation and
 * changes to the daily limit or sampling take effect within 30s.
 */
export async function authenticate(req: Request, need: KeyScope = 'ingest'): Promise<Authed | Response> {
  const key = extractKey(req)
  if (!key || !key.startsWith(API_KEY_PREFIX)) {
    return apiError(401, 'Missing or malformed API key. Send "Authorization: Bearer adk_…".')
  }
  // Throttle by key prefix before touching the database, so bad keys can't hammer it.
  const pre = limiter('ingest-auth', 200, 50).take(key.slice(0, 16))
  if (!pre.ok) return apiError(429, 'Too many requests', { 'Retry-After': String(pre.retryAfterSec) })

  const hash = sha256(key)
  let info = keyCache.get(hash)
  if (info === undefined || (info && Date.now() - info.cachedAt > KEY_CACHE_MS) || (info === null && Math.random() < 0.1)) {
    const db = await getDb()
    const [row] = await db
      .select({ id: apiKeys.id, projectId: apiKeys.projectId, scope: apiKeys.scope, settings: projects.settings })
      .from(apiKeys)
      .innerJoin(projects, eq(projects.id, apiKeys.projectId))
      .where(and(eq(apiKeys.keyHash, hash), isNull(apiKeys.revokedAt)))
      .limit(1)
    info = row ? { projectId: row.projectId, keyId: row.id, scope: row.scope, policy: policyFor(row.settings), cachedAt: Date.now() } : null
    keyCache.set(hash, info)
    if (keyCache.size > 5000) keyCache.delete(keyCache.keys().next().value!)
  }
  if (!info) return apiError(401, 'Invalid or revoked API key')
  if (info.scope !== need) {
    return apiError(403, need === 'read' ? 'This key can only send runs. Create a read key in Setup and settings to use the read API.' : 'This is a read key. Use an upload key to send runs.')
  }

  const rl = limiter('ingest', 100, 40).take(info.projectId)
  if (!rl.ok) return apiError(429, 'Rate limit exceeded for this project', { 'Retry-After': String(rl.retryAfterSec) })

  // Record last use at most once a minute per key.
  const last = keyTouched.get(info.keyId) ?? 0
  if (Date.now() - last > 60_000) {
    keyTouched.set(info.keyId, Date.now())
    const keyId = info.keyId
    getDb()
      .then((db) => db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, keyId)))
      .catch(() => {})
  }
  return { projectId: info.projectId, keyId: info.keyId, scope: info.scope, policy: info.policy }
}

/** Read the body with a hard size cap (checked while streaming) and gzip/deflate support. */
export async function readBody(req: Request): Promise<Uint8Array | Response> {
  const declared = Number(req.headers.get('content-length') ?? 0)
  if (declared > LIMITS.maxBodyBytes) return apiError(413, `Body exceeds ${LIMITS.maxBodyBytes / 1024 / 1024} MB`)
  if (!req.body) return new Uint8Array()
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > LIMITS.maxBodyBytes) {
      await reader.cancel().catch(() => {})
      return apiError(413, `Body exceeds ${LIMITS.maxBodyBytes / 1024 / 1024} MB`)
    }
    chunks.push(value)
  }
  let buf: Uint8Array = Buffer.concat(chunks)
  const encoding = req.headers.get('content-encoding')?.toLowerCase()
  try {
    if (encoding === 'gzip') buf = gunzipSync(buf, { maxOutputLength: LIMITS.maxBodyBytes * 4 })
    else if (encoding === 'deflate') buf = inflateSync(buf, { maxOutputLength: LIMITS.maxBodyBytes * 4 })
  } catch {
    return apiError(400, `Could not decode ${encoding} body (or it is larger than allowed when decompressed)`)
  }
  return buf
}

export function parseJsonBody(buf: Uint8Array): unknown | Response {
  try {
    return JSON.parse(new TextDecoder().decode(buf))
  } catch {
    return apiError(400, 'Body is not valid JSON')
  }
}

const limitNotified = ((globalThis as unknown as { __adLimitNotified?: Set<string> }).__adLimitNotified ??= new Set<string>())

export type IngestOutcome = { traces: number; spans: number; admission: Admission }

/** 429 for a request whose new runs were all refused by the daily limit; null otherwise. */
export function limitResponse(admission: Admission, wrote: number) {
  if (admission.limited === 0 || wrote > 0) return null
  return apiError(429, 'Daily run limit reached for this project. New runs are accepted again after midnight UTC; an admin can raise the limit in Setup and settings.', {
    'Retry-After': String(admission.retryAfterSec ?? 3600),
  })
}

/** Admit (daily limit, sampling), write, then process follow-up jobs after the response is sent. */
export async function ingest(auth: Authed, batch: NormalizedBatch): Promise<IngestOutcome> {
  const projectId = auth.projectId
  const db = await getDb()
  try {
    const admission = await admitBatch(db, projectId, batch, auth.policy)
    if (admission.limited > 0) {
      log.warn('ingest.limited', { projectId, limited: admission.limited })
      // Tell the team once per project per day; the in-memory check keeps repeated 429s off the database.
      const key = `${projectId}:${utcDay()}`
      if (!limitNotified.has(key)) {
        limitNotified.add(key)
        if (limitNotified.size > 10_000) limitNotified.clear()
        await notifySafely(db, projectId, {
          kind: 'limit_reached',
          title: 'Daily run limit reached',
          body: `New runs are refused until midnight UTC (limit: ${auth.policy.dailyRunLimit.toLocaleString('en-US')} a day). Raise the limit or lower the share of runs kept in Setup and settings.`,
          link: `/app/${projectId}/settings`,
          dedupeKey: `limit:${utcDay()}`,
        })
      }
    }
    const written = await writeBatch(db, projectId, admission.batch)
    const result = { ...written, admission }
    after(async () => {
      try {
        // On serverless there is no background loop: run the jobs this upload caused before the function ends.
        if (process.env.VERCEL) {
          const { runUntilQuiet } = await import('../worker')
          await runUntilQuiet(45_000)
        }
      } catch (err) {
        log.warn('ingest.after_failed', { error: err instanceof Error ? err.message : String(err) })
      }
    })
    return result
  } catch (err) {
    log.error('ingest.write_failed', { projectId, error: err instanceof Error ? err.message : String(err) })
    throw err
  }
}
