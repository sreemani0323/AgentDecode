import clsx from 'clsx'
import Link from 'next/link'
import { ActionButton } from '@/components/client'
import { Empty, PageHeader } from '@/components/ui'
import { getDb } from '@/db'
import { requireUser } from '@/lib/auth'
import { fmtRelative } from '@/lib/format'
import { KIND_LABEL, listNotifications, unreadCount } from '@/lib/notifications'
import { Shell } from '../shell'
import { markAllRead, markOneRead } from './actions'

export const metadata = { title: 'Inbox' }

const dayLabel = (d: Date, now = new Date()) => {
  const key = (x: Date) => x.toISOString().slice(0, 10)
  if (key(d) === key(now)) return 'Today'
  if (key(d) === key(new Date(now.getTime() - 86_400_000))) return 'Yesterday'
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' })
}

/*
 * One list, newest first, grouped by day. Unread items are bold with a dot; opening one marks it
 * read. Problem kinds are labeled in the problem color; the daily summary is not a problem.
 */
export default async function InboxPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const { show } = await searchParams
  const all = show === 'all'
  const user = await requireUser()
  const db = await getDb()
  const [items, unread] = await Promise.all([listNotifications(db, user.id, { unreadOnly: !all, limit: 200 }), unreadCount(db, user.id)])

  const groups: { label: string; items: typeof items }[] = []
  for (const n of items) {
    const label = dayLabel(n.createdAt)
    const last = groups[groups.length - 1]
    if (last?.label === label) last.items.push(n)
    else groups.push({ label, items: [n] })
  }

  return (
    <Shell>
      <PageHeader
        title="Inbox"
        description="New issues, alerts, worse releases and a daily summary for every project you're in. Choose what you get, and turn on browser notifications, in your account."
        actions={unread > 0 ? <ActionButton action={markAllRead} className="btn-secondary btn-sm" pendingText="Marking…">Mark all as read</ActionButton> : undefined}
      />
      <div className="max-w-3xl">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <nav aria-label="Show" className="flex rounded-md border border-line-strong bg-panel p-0.5">
            {[
              { id: undefined, label: `Unread${unread ? ` (${unread})` : ''}` },
              { id: 'all', label: 'All' },
            ].map((t) => (
              <Link
                key={t.label}
                href={t.id ? '/app/inbox?show=all' : '/app/inbox'}
                aria-current={(t.id === 'all') === all ? 'page' : undefined}
                className={clsx('px-3 h-8 flex items-center text-[13px] rounded', (t.id === 'all') === all ? 'bg-ink text-panel font-semibold' : 'text-muted hover:text-ink')}
              >
                {t.label}
              </Link>
            ))}
          </nav>
          <Link href="/app/account#notifications" className="text-[14px] link">Notification settings</Link>
        </div>

        {items.length === 0 ? (
          <Empty title={all ? 'Nothing here yet' : 'You’re all caught up'}>
            {all
              ? 'When AgentDecode finds a new issue, an alert fires or a release gets worse, it shows up here.'
              : 'No unread notifications. '}
            {!all && <Link className="link" href="/app/inbox?show=all">See earlier ones</Link>}
          </Empty>
        ) : (
          <div className="space-y-6">
            {groups.map((g) => (
              <section key={g.label} aria-label={g.label}>
                <h2 className="text-[13px] font-semibold text-muted mb-2">{g.label}</h2>
                <ul className="panel divide-y divide-line">
                  {g.items.map((n) => {
                    const isUnread = !n.readAt
                    const problem = n.kind !== 'digest'
                    return (
                      <li key={n.id} className="flex items-start gap-3 px-4 py-3.5">
                        <span className={clsx('mt-2 h-2 w-2 shrink-0 rounded-full', isUnread ? 'bg-ink' : 'bg-transparent')} aria-hidden="true" />
                        <a href={`/app/inbox/open/${n.id}`} className="min-w-0 flex-1 group">
                          <span className={clsx('block text-[12px] font-semibold', problem ? 'text-signal-ink' : 'text-muted')}>{KIND_LABEL[n.kind].label}</span>
                          <span className={clsx('block group-hover:underline', isUnread ? 'font-bold' : 'font-normal')}>
                            {n.title}
                            {isUnread && <span className="sr-only"> (unread)</span>}
                          </span>
                          {n.body && <span className="block text-[14px] text-muted mt-0.5 line-clamp-2">{n.body}</span>}
                          <span className="block text-[13px] text-muted mt-1">
                            In {n.projectName}, <time dateTime={n.createdAt.toISOString()} title={n.createdAt.toISOString()}>{fmtRelative(n.createdAt)}</time>
                          </span>
                        </a>
                        {isUnread && (
                          <ActionButton action={markOneRead.bind(null, n.id)} className="btn-ghost btn-sm shrink-0" pendingText="…">
                            Mark read
                          </ActionButton>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </Shell>
  )
}
