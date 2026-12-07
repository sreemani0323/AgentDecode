'use client'

import clsx from 'clsx'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { Logo } from './ui'

type P = { id: string; name: string; workspaceName: string }

export function Sidebar({ projectId, projects, user, openIssues, logout }: { projectId?: string; projects: P[]; user: { name: string; email: string }; openIssues?: number; logout: () => Promise<void> }) {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(false), [pathname])
  const current = projects.find((p) => p.id === projectId)
  const base = projectId ? `/app/${projectId}` : null
  const nav = base
    ? [
        { href: base, label: 'Overview', exact: true },
        { href: `${base}/traces`, label: 'Traces' },
        { href: `${base}/issues`, label: 'Issues', badge: openIssues },
        { href: `${base}/alerts`, label: 'Alerts' },
        { href: `${base}/settings`, label: 'Settings' },
      ]
    : []

  const content = (
    <div className="flex h-full flex-col gap-4 p-3">
      <Link href="/app" className="flex items-center gap-2 px-2 pt-1 font-semibold tracking-tight">
        <Logo className="h-5 w-5" /> AgentDecode
      </Link>
      <ProjectSwitcher projects={projects} current={current} />
      <nav aria-label="Project" className="flex flex-col gap-0.5">
        {nav.map((n) => {
          const active = n.exact ? pathname === n.href : pathname.startsWith(n.href)
          return (
            <Link
              key={n.href}
              href={n.href}
              aria-current={active ? 'page' : undefined}
              className={clsx('flex items-center justify-between rounded px-2 h-8 text-sm', active ? 'bg-sunk text-ink font-medium' : 'text-muted hover:text-ink hover:bg-sunk/60')}
            >
              {n.label}
              {!!n.badge && <span className="num text-2xs rounded bg-signal/15 text-signal-ink px-1.5 py-px">{n.badge > 99 ? '99+' : n.badge}</span>}
            </Link>
          )
        })}
      </nav>
      <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-3">
        <Link href="/docs" className="rounded px-2 h-8 flex items-center text-sm text-muted hover:text-ink hover:bg-sunk/60">Docs</Link>
        <Link href="/app/workspace" className={clsx('rounded px-2 h-8 flex items-center text-sm hover:bg-sunk/60', pathname === '/app/workspace' ? 'text-ink font-medium bg-sunk' : 'text-muted hover:text-ink')}>Workspace & team</Link>
        <div className="px-2 pt-2 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm truncate">{user.name || user.email}</div>
            <div className="text-2xs text-faint truncate">{user.email}</div>
          </div>
          <form action={logout}>
            <button className="text-xs text-muted hover:text-ink" type="submit">Log out</button>
          </form>
        </div>
      </div>
    </div>
  )

  return (
    <>
      <div className="md:hidden sticky top-0 z-30 flex items-center justify-between border-b border-line bg-panel px-4 h-12">
        <Link href="/app" className="flex items-center gap-2 font-semibold">
          <Logo className="h-5 w-5" /> <span className="truncate max-w-[50vw]">{current?.name ?? 'AgentDecode'}</span>
        </Link>
        <button type="button" className="btn-ghost" aria-expanded={open} aria-controls="mobile-nav" onClick={() => setOpen((o) => !o)}>
          {open ? 'Close' : 'Menu'}
        </button>
      </div>
      {open && (
        <div id="mobile-nav" className="md:hidden fixed inset-0 top-12 z-20 bg-panel overflow-y-auto">
          {content}
        </div>
      )}
      <aside className="hidden md:block w-56 shrink-0 border-r border-line bg-panel h-dvh sticky top-0">{content}</aside>
    </>
  )
}

function ProjectSwitcher({ projects, current }: { projects: P[]; current?: P }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false
    }
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [])
  const groups = [...new Set(projects.map((p) => p.workspaceName))]
  return (
    <details ref={ref} className="relative">
      <summary className="list-none cursor-pointer rounded border border-line px-2.5 py-1.5 hover:bg-sunk [&::-webkit-details-marker]:hidden">
        <div className="text-2xs text-faint truncate">{current?.workspaceName ?? 'Project'}</div>
        <div className="flex items-center justify-between gap-2 text-sm font-medium">
          <span className="truncate">{current?.name ?? 'Choose a project'}</span>
          <span className="text-faint text-xs" aria-hidden>⌄</span>
        </div>
      </summary>
      <div className="absolute left-0 right-0 z-40 mt-1 rounded-lg border border-line bg-panel p-1 shadow-lg max-h-80 overflow-y-auto">
        {groups.map((g) => (
          <div key={g} className="py-1">
            <div className="px-2 pb-1 text-2xs text-faint">{g}</div>
            {projects
              .filter((p) => p.workspaceName === g)
              .map((p) => (
                <Link key={p.id} href={`/app/${p.id}`} className={clsx('block rounded px-2 py-1.5 text-sm truncate hover:bg-sunk', p.id === current?.id && 'font-medium')}>
                  {p.name}
                </Link>
              ))}
          </div>
        ))}
        <Link href="/app/new" className="block rounded px-2 py-1.5 text-sm text-muted hover:text-ink hover:bg-sunk border-t border-line mt-1">
          New project
        </Link>
      </div>
    </details>
  )
}
