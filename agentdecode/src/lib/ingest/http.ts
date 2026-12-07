import 'server-only'
import { and, eq, isNull } from 'drizzle-orm'
import { after, NextResponse } from 'next/server'
import { gunzipSync, inflateSync } from 'node:zlib'
import { getDb } from '@/db'
import { apiKeys } from '@/db/schema'
import { API_KEY_PREFIX, sha256 } from '../crypto'
import { log } from '../log'
import { limiter } from '../rate-limit'
import { LIMITS, type NormalizedBatch } from './types'
import { writeBatch } from './write'

export function apiError(status: number, error: string, headers?: Record<string, string>) {
  return NextResponse.json({ error }, { status, headers })
}

type KeyInfo = { projectId: string; keyId: string; cachedAt: number }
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

/** Resolve the project for an API key. Cached briefly; revocation takes effect within 30s. */
export async function authenticate(req: Request): Promise<{ projectId: string; keyId: string } | Response> {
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
    const row = await db.query.apiKeys.findFirst({
      where: and(eq(apiKeys.keyHash, hash), isNull(apiKeys.revokedAt)),
      columns: { id: true, projectId: true },
    })
    info = row ? { projectId: row.projectId, keyId: row.id, cachedAt: Date.now() } : null
    keyCache.set(hash, info)
    if (keyCache.size > 5000) keyCache.delete(keyCache.keys().next().value!)
  }
  if (!info) return apiError(401, 'Invalid or revoked API key')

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
  return { projectId: info.projectId, keyId: info.keyId }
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

/** Write the batch, then process its follow-up jobs after the response is sent. */
export async function ingest(projectId: string, batch: NormalizedBatch) {
  const db = await getDb()
  try {
    const result = await writeBatch(db, projectId, batch)
    after(async () => {
      try {
        const { runJobs } = await import('../worker')
        // On serverless there is no background loop, so give analysis a moment and run it here.
        if (process.env.VERCEL) {
          await new Promise((r) => setTimeout(r, 3_500))
          await runJobs(6_000)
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
