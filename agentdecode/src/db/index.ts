import path from 'node:path'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import * as schema from './schema'

export type DB = NodePgDatabase<typeof schema>
type Driver = 'postgres' | 'pglite'
type Handle = { driver: Driver; db: Promise<DB>; close: () => Promise<void> }

const g = globalThis as unknown as { __agentdecodeDb?: Handle }

function migrationsDir() {
  return process.env.MIGRATIONS_DIR ?? path.join(process.cwd(), 'drizzle')
}

/**
 * DATABASE_URL=postgres://…          → node-postgres pool (production: Supabase, Neon, RDS, …)
 * DATABASE_URL unset / pglite://dir   → embedded PGlite (zero-config local dev); pglite://memory for tests
 *
 * The handle lives on globalThis so dev reloads and separate server bundles share one pool
 * (and never open the same PGlite directory twice).
 */
function create(): Handle {
  const url = process.env.DATABASE_URL ?? ''
  const autoMigrate = process.env.AUTO_MIGRATE !== 'false'
  let close: () => Promise<void> = async () => {}

  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) {
    const db = (async () => {
      const { Pool } = (await import('pg')).default
      const { drizzle } = await import('drizzle-orm/node-postgres')
      const pool = new Pool({
        connectionString: url,
        max: Number(process.env.DATABASE_POOL_SIZE ?? 10),
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 10_000,
        ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      })
      close = () => pool.end()
      const db = drizzle(pool, { schema })
      if (autoMigrate) {
        const { migrate } = await import('drizzle-orm/node-postgres/migrator')
        await migrate(db, { migrationsFolder: migrationsDir() })
      }
      return db
    })()
    return { driver: 'postgres', db, close: () => close() }
  }

  const dir = url.startsWith('pglite://') ? url.slice('pglite://'.length) : path.join(process.cwd(), '.data', 'pglite')
  const db = (async () => {
    if (dir !== 'memory') (await import('node:fs')).mkdirSync(dir, { recursive: true })
    const { PGlite } = await import('@electric-sql/pglite')
    const { drizzle } = await import('drizzle-orm/pglite')
    const client = dir === 'memory' ? new PGlite() : new PGlite(dir)
    close = () => client.close()
    const db = drizzle(client, { schema })
    const { migrate } = await import('drizzle-orm/pglite/migrator')
    await migrate(db, { migrationsFolder: migrationsDir() })
    return db as unknown as DB
  })()
  return { driver: 'pglite', db, close: () => close() }
}

function handle(): Handle {
  if (!g.__agentdecodeDb) {
    const h = create()
    g.__agentdecodeDb = h
    // A failed connect/migrate must not poison the process: let the next caller retry.
    h.db.catch(() => {
      if (g.__agentdecodeDb === h) g.__agentdecodeDb = undefined
    })
  }
  return g.__agentdecodeDb
}

/** Resolve the database, running pending migrations on first use. */
export function getDb(): Promise<DB> {
  return handle().db
}

export function dbDriver(): Driver {
  return handle().driver
}

export async function closeDb() {
  const h = g.__agentdecodeDb
  if (!h) return
  g.__agentdecodeDb = undefined
  await h.db.catch(() => {})
  await h.close()
}

export { schema }
