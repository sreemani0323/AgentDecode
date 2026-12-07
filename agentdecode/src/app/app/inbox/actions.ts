'use server'

import { eq } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { getDb } from '@/db'
import { users, type NotificationKind } from '@/db/schema'
import { requireUser } from '@/lib/auth'
import { KINDS, markRead } from '@/lib/notifications'

export type InboxState = { error?: string; ok?: string } | undefined

export async function markAllRead(): Promise<InboxState> {
  const user = await requireUser()
  await markRead(await getDb(), user.id)
  revalidatePath('/app', 'layout')
  return { ok: 'All marked as read.' }
}

export async function markOneRead(id: string): Promise<InboxState> {
  const user = await requireUser()
  await markRead(await getDb(), user.id, [id])
  revalidatePath('/app', 'layout')
  return undefined
}

/** Save which kinds of notification this person gets. Unchecked kinds are muted. */
export async function saveNotificationPrefs(_prev: InboxState, form: FormData): Promise<InboxState> {
  const user = await requireUser()
  const muted = KINDS.filter((k) => form.get(`kind_${k}`) !== 'on') as NotificationKind[]
  const db = await getDb()
  await db.update(users).set({ notificationPrefs: { muted } }).where(eq(users.id, user.id))
  revalidatePath('/app/account')
  return { ok: muted.length === KINDS.length ? 'Saved. You won’t get any notifications.' : 'Notification choices saved.' }
}
