'use client'

import { useActionState } from 'react'
import { FormMessage, Submit, useToastOnSuccess } from '@/components/client'
import { saveNotificationPrefs, type InboxState } from './actions'

type Kind = { id: string; label: string; describe: string; on: boolean }

export function NotificationPrefsForm({ kinds }: { kinds: Kind[] }) {
  const [state, action] = useActionState<InboxState, FormData>(saveNotificationPrefs, undefined)
  useToastOnSuccess(state)
  return (
    <form action={action} className="space-y-4">
      <fieldset className="space-y-3">
        <legend className="sr-only">Notify me when</legend>
        {kinds.map((k) => (
          <label key={k.id} className="flex items-start gap-2.5">
            <input type="checkbox" name={`kind_${k.id}`} defaultChecked={k.on} className="mt-1" />
            <span>
              <span className="font-semibold">{k.label}</span>
              <span className="block text-[13px] text-muted mt-0.5">{k.describe}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {state?.error && <FormMessage state={state} />}
      <Submit pendingText="Saving…">Save choices</Submit>
    </form>
  )
}
