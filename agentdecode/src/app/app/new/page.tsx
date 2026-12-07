import { requireUser } from '@/lib/auth'
import { listUserWorkspaces } from '@/lib/queries'
import { Shell } from '../shell'
import { NewProjectForm } from './form'

export const metadata = { title: 'New project' }

export default async function NewProjectPage() {
  const user = await requireUser()
  const workspaces = await listUserWorkspaces(user.id)
  return (
    <Shell>
      <div className="max-w-md">
        <h1 className="text-[25px] leading-tight font-bold">New project</h1>
        <p className="text-muted mt-1.5 mb-6">A project holds the runs of one agent in one environment, with its own API keys, rules and alerts. For example, &ldquo;Support bot (production)&rdquo; and &ldquo;Support bot (staging)&rdquo;.</p>
        <NewProjectForm workspaces={workspaces} />
      </div>
    </Shell>
  )
}
