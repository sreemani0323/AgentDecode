import { ActionButton } from '@/components/client'
import { requireProject } from '@/lib/auth'
import { deleteExampleProject } from '../actions'
import { Shell } from '../shell'

export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const { project, role } = await requireProject(projectId)
  return (
    <Shell projectId={projectId}>
      {project.isExample && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-line-strong bg-panel px-4 py-3">
          <p className="text-[14px]">
            <strong>Example data.</strong> These runs were generated to show what AgentDecode finds. They didn&apos;t come from your agent.
          </p>
          {role !== 'member' && (
            <ActionButton
              action={deleteExampleProject.bind(null, projectId)}
              className="btn-ghost btn-sm"
              pendingText="Deleting…"
              confirm={{ title: 'Delete the example project?', body: 'Its generated runs and issues are deleted. Your own projects aren’t affected.', action: 'Delete example project' }}
            >
              Delete example project
            </ActionButton>
          )}
        </div>
      )}
      {children}
    </Shell>
  )
}
