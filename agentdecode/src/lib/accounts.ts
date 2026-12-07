import 'server-only'
import type { DB } from '@/db'
import { memberships, projects, users, workspaces } from '@/db/schema'

/** Create a user with their own workspace and a first, empty project. */
export async function provisionAccount(
  db: DB,
  a: { email: string; name: string; passwordHash: string | null; githubId?: string | null; googleId?: string | null; emailVerified?: boolean },
) {
  return db.transaction(async (tx) => {
    const [u] = await tx
      .insert(users)
      .values({
        email: a.email,
        name: a.name,
        passwordHash: a.passwordHash,
        githubId: a.githubId ?? null,
        googleId: a.googleId ?? null,
        emailVerifiedAt: a.emailVerified ? new Date() : null,
      })
      .returning()
    const first = a.name.split(' ')[0] || a.email.split('@')[0]
    const [ws] = await tx.insert(workspaces).values({ name: `${first}'s workspace` }).returning()
    await tx.insert(memberships).values({ workspaceId: ws.id, userId: u.id, role: 'owner' })
    await tx.insert(projects).values({ workspaceId: ws.id, name: 'My agent' })
    return u
  })
}
