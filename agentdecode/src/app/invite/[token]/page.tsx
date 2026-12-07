import { and, eq, gt, isNull } from 'drizzle-orm'
import Link from 'next/link'
import { getDb } from '@/db'
import { invites, workspaces } from '@/db/schema'
import { ActionButton } from '@/components/client'
import { Wordmark } from '@/components/ui'
import { acceptInvite } from '@/app/app/actions'
import { getUser } from '@/lib/auth'
import { sha256 } from '@/lib/crypto'

export const metadata = { title: 'Join workspace' }

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const db = await getDb()
  const [row] = await db
    .select({ email: invites.email, workspace: workspaces.name })
    .from(invites)
    .innerJoin(workspaces, eq(workspaces.id, invites.workspaceId))
    .where(and(eq(invites.tokenHash, sha256(token)), isNull(invites.acceptedAt), gt(invites.expiresAt, new Date())))
    .limit(1)
  const user = await getUser()

  return (
    <div className="min-h-dvh flex flex-col">
      <header className="px-6 py-5"><Wordmark /></header>
      <main className="flex-1 flex justify-center px-4 pt-[10vh]">
        <div className="w-full max-w-sm">
          {!row ? (
            <>
              <h1 className="text-xl font-semibold">This invite can&apos;t be used</h1>
              <p className="text-sm text-muted mt-2">It may have expired, been revoked, or already been accepted. Ask for a new invite.</p>
            </>
          ) : (
            <>
              <h1 className="text-xl font-semibold">Join {row.workspace}</h1>
              <p className="text-sm text-muted mt-2">This invite is for <span className="text-ink">{row.email}</span>.</p>
              <div className="mt-6">
                {user ? (
                  <ActionButton action={acceptInvite.bind(null, token)} className="btn-primary" pendingText="Joining…">
                    Join as {user.email}
                  </ActionButton>
                ) : (
                  <div className="flex gap-2">
                    <Link className="btn-primary" href={`/signup?invite=${token}&email=${encodeURIComponent(row.email)}`}>Create account</Link>
                    <Link className="btn-secondary" href={`/login?invite=${token}`}>Log in</Link>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  )
}
