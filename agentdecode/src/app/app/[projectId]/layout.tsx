import { requireProject } from '@/lib/auth'
import { Shell } from '../shell'

export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  await requireProject(projectId)
  return <Shell projectId={projectId}>{children}</Shell>
}
