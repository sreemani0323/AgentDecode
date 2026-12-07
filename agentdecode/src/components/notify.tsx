'use client'

import { useEffect, useState } from 'react'

/*
 * Browser notifications while AgentDecode is open in a tab. Turned on per browser (it needs the
 * browser's permission, which is per device anyway), so the choice is kept in localStorage.
 * Tabs poll for new notifications every 30 seconds (60 when hidden); a notification's id is its
 * tag, so several open tabs show it once.
 */

const KEY = 'ad_browser_notify'
const supported = () => typeof window !== 'undefined' && 'Notification' in window

export function browserNotifyEnabled() {
  return supported() && Notification.permission === 'granted' && localStorage.getItem(KEY) === 'on'
}

type Item = { id: string; title: string; body: string; project: string }

function show(n: Item) {
  const note = new Notification(n.title, { body: `${n.project}${n.body ? `: ${n.body}` : ''}`.slice(0, 200), tag: n.id, icon: '/icon.svg' })
  note.onclick = () => {
    window.focus()
    window.location.href = `/app/inbox/open/${n.id}`
    note.close()
  }
}

/** The live unread count for the sidebar; also raises browser notifications for new items. */
export function useInbox(initial: number) {
  const [unread, setUnread] = useState(initial)
  useEffect(() => setUnread(initial), [initial])
  useEffect(() => {
    let since: string | null = null
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      try {
        const r = await fetch(`/api/app/notifications${since ? `?since=${encodeURIComponent(since)}` : ''}`, { cache: 'no-store' })
        if (r.ok) {
          const d = (await r.json()) as { unread: number; now: string; items: Item[] }
          setUnread(d.unread)
          since = d.now
          if (browserNotifyEnabled()) for (const n of d.items.slice(0, 3).reverse()) show(n)
        }
      } catch {
        /* offline or signed out: try again next tick */
      }
      if (!stop) timer = setTimeout(tick, document.visibilityState === 'visible' ? 30_000 : 60_000)
    }
    timer = setTimeout(tick, 1_000)
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [])
  return unread
}

type State = 'unsupported' | 'denied' | 'off' | 'on'

/** "Browser notifications" control for the account page. */
export function BrowserNotifications() {
  const [state, setState] = useState<State | null>(null)
  const read = (): State => (!supported() ? 'unsupported' : Notification.permission === 'denied' ? 'denied' : browserNotifyEnabled() ? 'on' : 'off')
  useEffect(() => setState(read()), [])

  const turnOn = async () => {
    const p = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
    if (p === 'granted') {
      localStorage.setItem(KEY, 'on')
      new Notification('Browser notifications are on', { body: 'You’ll see new issues, alerts and worse releases here while AgentDecode is open in a tab.', icon: '/icon.svg', tag: 'ad-test' })
    }
    setState(read())
  }
  const turnOff = () => {
    localStorage.setItem(KEY, 'off')
    setState(read())
  }

  if (state === null) return <p className="text-[14px] text-muted">Checking this browser…</p>
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-[14px] flex-1 min-w-[16rem]" role="status">
        {state === 'on' && <>On in this browser. Notifications appear while AgentDecode is open in a tab, even in the background.</>}
        {state === 'off' && <>Off in this browser.</>}
        {state === 'denied' && <>This browser blocks notifications from AgentDecode. Allow them in the site settings (the icon left of the address), then reload.</>}
        {state === 'unsupported' && <>This browser can&rsquo;t show notifications.</>}
      </p>
      {state === 'off' && <button type="button" className="btn-secondary btn-sm" onClick={turnOn}>Turn on in this browser</button>}
      {state === 'on' && <button type="button" className="btn-ghost btn-sm" onClick={turnOff}>Turn off</button>}
    </div>
  )
}
