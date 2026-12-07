import { redirect } from 'next/navigation'
import { getUser } from '@/lib/auth'

export async function redirectIfSignedIn(next?: string) {
  if (await getUser()) redirect(next && next.startsWith('/') && !next.startsWith('//') ? next : '/app')
}
