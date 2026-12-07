/**
 * Create a demo account with a project full of sample agent runs and an API key.
 * For local development and demos only.
 *
 *   npm run seed                       # demo@agentdecode.local, password printed once
 *   SEED_EMAIL=me@x.dev SEED_PASSWORD=… npm run seed
 */
import { sql } from 'drizzle-orm'
import { closeDb, getDb } from '@/db'
import { apiKeys, memberships, projects, users, workspaces } from '@/db/schema'
import { generateApiKey, hashPassword, randomToken } from '@/lib/crypto'
import { loadDemoData } from '@/lib/demo'

const email = (process.env.SEED_EMAIL ?? 'demo@agentdecode.local').toLowerCase()
const password = process.env.SEED_PASSWORD ?? randomToken(14)
const db = await getDb()

const existing = await db.query.users.findFirst({ where: sql`lower(${users.email}) = ${email}` })
if (existing) {
  console.log(`${email} already exists; nothing to do. Delete it or set SEED_EMAIL to seed another account.`)
  await closeDb()
  process.exit(0)
}

const { project } = await db.transaction(async (tx) => {
  const [u] = await tx.insert(users).values({ email, name: 'Demo User', passwordHash: await hashPassword(password) }).returning()
  const [ws] = await tx.insert(workspaces).values({ name: 'Demo workspace' }).returning()
  await tx.insert(memberships).values({ workspaceId: ws.id, userId: u.id, role: 'owner' })
  const [p] = await tx.insert(projects).values({ workspaceId: ws.id, name: 'Example: support agent', isExample: true, retentionDays: 365 }).returning()
  return { project: p }
})

const key = generateApiKey()
await db.insert(apiKeys).values({ projectId: project.id, name: 'Seed', prefix: key.prefix, keyHash: key.hash })

console.log('Loading sample runs and analyzing them…')
await loadDemoData(db, project.id)

console.log(`
Seeded.
  Log in:   ${email}
  Password: ${process.env.SEED_PASSWORD ? '(from SEED_PASSWORD)' : password}
  API key:  ${key.key}
  Project:  /app/${project.id}
`)
await closeDb()
