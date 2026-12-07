import 'server-only'
import { and, eq, gt, isNull } from 'drizzle-orm'
import type { DB } from '@/db'
import { emailVerifications, users } from '@/db/schema'
import { randomToken, sha256 } from './crypto'
import { env } from './env'
import { sendEmail } from './notify'

const DAY = 86_400_000

/** Email a one-time link that confirms the address. Valid 24 hours; only the hash is stored. */
export async function sendVerification(db: DB, user: { id: string; email: string }) {
  const token = randomToken(32)
  await db.insert(emailVerifications).values({ tokenHash: sha256(token), userId: user.id, expiresAt: new Date(Date.now() + DAY) })
  const link = `${env.appUrl}/api/auth/verify-email?token=${token}`
  return sendEmail(
    user.email,
    'Confirm your email for AgentDecode',
    `Confirm that this is your email address:\n\n${link}\n\nThe link works once and expires in 24 hours. If you didn't create an AgentDecode account, ignore this email.`,
  )
}

/** Use a confirmation token. Returns the user id it confirmed, or null if it is unknown, used or expired. */
export async function confirmVerification(db: DB, token: string): Promise<string | null> {
  const row = await db.query.emailVerifications.findFirst({
    where: and(eq(emailVerifications.tokenHash, sha256(token)), isNull(emailVerifications.usedAt), gt(emailVerifications.expiresAt, new Date())),
  })
  if (!row) return null
  await db.transaction(async (tx) => {
    await tx.update(emailVerifications).set({ usedAt: new Date() }).where(eq(emailVerifications.tokenHash, row.tokenHash))
    await tx.update(users).set({ emailVerifiedAt: new Date() }).where(and(eq(users.id, row.userId), isNull(users.emailVerifiedAt)))
  })
  return row.userId
}
