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
        <h1 className="text-xl font-semibold tracking-tight">New project</h1>
        <p className="text-sm text-muted mt-1 mb-6">Use one project per agent or environment, for example &ldquo;support-bot (prod)&rdquo;.</p>
        <NewProjectForm workspaces={workspaces} />
      </div>
    </Shell>
  )
}
