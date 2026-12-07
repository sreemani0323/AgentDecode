/**
 * Print a one-hour password reset link for an account. For servers without email set up.
 *
 *   npm run reset-link -- someone@example.com
 */
import { sql } from 'drizzle-orm'
import { closeDb, getDb } from '@/db'
import { passwordResets, users } from '@/db/schema'
import { randomToken, sha256 } from '@/lib/crypto'

const email = process.argv[2]?.toLowerCase()
if (!email) {
  console.error('Usage: npm run reset-link -- someone@example.com')
  process.exit(1)
}
const db = await getDb()
const user = await db.query.users.findFirst({ where: sql`lower(${users.email}) = ${email}` })
if (!user) {
  console.error(`No account with the email ${email}.`)
  await closeDb()
  process.exit(1)
}
const token = randomToken(48)
await db.insert(passwordResets).values({ tokenHash: sha256(token), userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) })
const base = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '')
console.log(`Send this link to ${email}. It works once, for one hour:\n\n${base}/reset-password?token=${token}\n`)
await closeDb()
