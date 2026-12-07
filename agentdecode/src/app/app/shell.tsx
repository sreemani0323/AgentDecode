import { and, eq, sql } from 'drizzle-orm'
import { getDb } from '@/db'
import { issues } from '@/db/schema'
import { Sidebar } from '@/components/sidebar'
import { logout } from '@/app/(auth)/actions'
import { requireUser } from '@/lib/auth'
import { listUserProjects } from '@/lib/queries'
import { unreadCount } from '@/lib/notifications'
import { getTheme } from '@/lib/theme'

export async function Shell({ projectId, children }: { projectId?: string; children: React.ReactNode }) {
  const user = await requireUser()
  const db0 = await getDb()
  const [projects, theme, unread] = await Promise.all([listUserProjects(user.id), getTheme(), unreadCount(db0, user.id)])
  let openIssues: number | undefined
  if (projectId) {
    const db = await getDb()
    const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(issues).where(and(eq(issues.projectId, projectId), eq(issues.status, 'open')))
    openIssues = r?.n
  }
  return (
    <div className="md:flex min-h-dvh">
      <Sidebar projectId={projectId} projects={projects} user={user} openIssues={openIssues} unread={unread} logout={logout} theme={theme} />
      <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-10 py-7 max-w-[1400px]">{children}</main>
    </div>
  )
}
