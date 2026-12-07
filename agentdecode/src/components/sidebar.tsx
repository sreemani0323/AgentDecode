'use client'

import clsx from 'clsx'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { useInbox } from './notify'
import { ThemeSwitch, type Theme } from './theme'
import { Logo } from './ui'

type P = { id: string; name: string; workspaceName: string; isExample: boolean }

/*
 * Navigation names are what users call things ("Runs"), not internal terms ("traces").
 * The open-issue count is the only orange in the sidebar: it is the one number that asks for attention.
 */
export function Sidebar({ projectId, projects, user, openIssues, unread: initialUnread = 0, logout, theme }: { projectId?: string; projects: P[]; user: { name: string; email: string }; openIssues?: number; unread?: number; logout: () => Promise<void>; theme: Theme }) {
  const pathname = usePathname()
  const unread = useInbox(initialUnread)
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(false), [pathname])
  const current = projects.find((p) => p.id === projectId)
  const base = projectId ? `/app/${projectId}` : null
  const nav = base
    ? [
        { href: base, label: 'Overview', exact: true },
        { href: `${base}/issues`, label: 'Issues', badge: openIssues },
        { href: `${base}/traces`, label: 'Runs' },
        { href: `${base}/releases`, label: 'Releases' },
        { href: `${base}/alerts`, label: 'Alerts' },
        { href: `${base}/settings`, label: 'Setup and settings' },
      ]
    : []

  const item = (active: boolean) =>
    clsx('flex items-center justify-between rounded-md px-2.5 h-9 text-[14px]', active ? 'bg-sunk text-ink font-semibold' : 'text-muted hover:text-ink hover:bg-sunk/70')

  const content = (
    <div className="flex h-full flex-col gap-5 p-3">
      <Link href="/app" className="hidden md:flex items-center gap-2 px-2 pt-1.5 font-bold">
        <Logo className="h-6 w-6" /> AgentDecode
      </Link>
      <ProjectSwitcher projects={projects} current={current} />
      {nav.length > 0 && (
        <nav aria-label="Project" className="flex flex-col gap-0.5">
          {nav.map((n) => {
            const active = n.exact ? pathname === n.href : pathname.startsWith(n.href)
            return (
              <Link key={n.href} href={n.href} aria-current={active ? 'page' : undefined} className={item(active)}>
                {n.label}
                {!!n.badge && (
                  <span className="num text-[12px] font-bold rounded-full bg-signal text-[#16181D] min-w-[1.5rem] px-1.5 h-5 grid place-items-center" aria-label={`${n.badge} open`}>
                    {n.badge > 99 ? '99+' : n.badge}
                  </span>
                )}
              </Link>
            )
          })}
        </nav>
      )}
      <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-3">
        <Link href="/app/inbox" className={item(pathname === '/app/inbox')} aria-current={pathname === '/app/inbox' ? 'page' : undefined}>
          Inbox
          {unread > 0 && (
            <span className="num text-[12px] font-bold rounded-full bg-ink text-panel min-w-[1.5rem] px-1.5 h-5 grid place-items-center" aria-label={`${unread} unread`}>
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </Link>
        <Link href="/docs" className={item(false)}>Docs</Link>
        <Link href="/app/workspace" className={item(pathname === '/app/workspace')} aria-current={pathname === '/app/workspace' ? 'page' : undefined}>Team</Link>
        <Link href="/app/account" className={item(pathname === '/app/account')} aria-current={pathname === '/app/account' ? 'page' : undefined}>
          <span className="min-w-0">
            <span className="block truncate">Account</span>
          </span>
        </Link>
        <div className="px-2.5 pt-2 flex items-center justify-between gap-2">
          <span className="text-[13px] text-muted">Theme</span>
          <ThemeSwitch initial={theme} />
        </div>
        <div className="px-2.5 pt-2 flex items-center justify-between gap-2">
          <span className="text-[13px] text-muted truncate" title={user.email}>{user.email}</span>
          <form action={logout}>
            <button className="text-[13px] font-semibold text-muted hover:text-ink" type="submit">Log out</button>
          </form>
        </div>
      </div>
    </div>
  )

  return (
    <>
      <div className="md:hidden sticky top-0 z-30 flex items-center justify-between border-b border-line bg-panel px-4 h-14">
        <Link href="/app" className="flex items-center gap-2 font-bold min-w-0">
          <Logo className="h-6 w-6" /> <span className="truncate max-w-[55vw]">{current?.name ?? 'AgentDecode'}</span>
        </Link>
        <button type="button" className="btn-secondary btn-sm" aria-expanded={open} aria-controls="mobile-nav" onClick={() => setOpen((o) => !o)}>
          {open ? 'Close menu' : 'Menu'}
        </button>
      </div>
      {open && (
        <div id="mobile-nav" className="md:hidden fixed inset-0 top-14 z-20 bg-panel overflow-y-auto">
          {content}
        </div>
      )}
      <aside className="hidden md:block w-60 shrink-0 border-r border-line bg-panel h-dvh sticky top-0">{content}</aside>
    </>
  )
}

function ProjectSwitcher({ projects, current }: { projects: P[]; current?: P }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && ref.current) ref.current.open = false
    }
    document.addEventListener('click', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', esc)
    }
  }, [])
  const groups = [...new Set(projects.map((p) => p.workspaceName))]
  return (
    <details ref={ref} className="relative">
      <summary className="list-none cursor-pointer rounded-md border border-line-strong px-2.5 py-2 hover:bg-sunk [&::-webkit-details-marker]:hidden">
        <span className="block text-[12px] text-muted truncate">{current?.workspaceName ?? 'Project'}</span>
        <span className="flex items-center justify-between gap-2 text-[14px] font-semibold">
          <span className="truncate">{current?.name ?? 'Choose a project'}</span>
          <svg viewBox="0 0 12 12" className="h-3 w-3 text-muted shrink-0" aria-hidden="true"><path d="m3 4.5 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
        </span>
        {current?.isExample && <span className="mt-1 inline-block text-[12px] text-muted border border-dashed border-line-strong rounded px-1">Example data</span>}
      </summary>
      <div className="absolute left-0 right-0 z-40 mt-1 rounded-lg border border-line bg-panel p-1 shadow-lg max-h-80 overflow-y-auto">
        {groups.map((g) => (
          <div key={g} className="py-1">
            <div className="px-2 pb-1 text-[12px] text-muted">{g}</div>
            {projects
              .filter((p) => p.workspaceName === g)
              .map((p) => (
                <Link key={p.id} href={`/app/${p.id}`} className={clsx('flex items-center justify-between gap-2 rounded px-2 py-1.5 text-[14px] hover:bg-sunk', p.id === current?.id && 'font-semibold')}>
                  <span className="truncate">{p.name}</span>
                  {p.isExample && <span className="text-[12px] text-muted shrink-0">Example</span>}
                </Link>
              ))}
          </div>
        ))}
        <Link href="/app/new" className="block rounded px-2 py-1.5 text-[14px] text-muted hover:text-ink hover:bg-sunk border-t border-line mt-1">
          New project
        </Link>
      </div>
    </details>
  )
}
