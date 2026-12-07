import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth'
import { listUserProjects } from '@/lib/queries'

export default async function AppIndex() {
  const user = await requireUser()
  const projects = await listUserProjects(user.id)
  redirect(projects[0] ? `/app/${projects[0].id}` : '/app/new')
}
