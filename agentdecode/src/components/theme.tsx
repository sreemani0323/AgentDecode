'use client'

import clsx from 'clsx'
import { useState } from 'react'

import { THEME_COOKIE, type Theme } from '@/lib/theme-values'

export type { Theme }

const OPTIONS: { value: Theme; label: string; icon: React.ReactNode }[] = [
  {
    value: 'light',
    label: 'Light',
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <circle cx="10" cy="10" r="3.5" />
        <path d="M10 2v1.8M10 16.2V18M2 10h1.8M16.2 10H18M4.3 4.3l1.3 1.3M14.4 14.4l1.3 1.3M4.3 15.7l1.3-1.3M14.4 5.6l1.3-1.3" />
      </svg>
    ),
  },
  {
    value: 'dark',
    label: 'Dark',
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
        <path d="M16.5 12.2A6.8 6.8 0 0 1 7.8 3.5a6.8 6.8 0 1 0 8.7 8.7Z" />
      </svg>
    ),
  },
  {
    value: 'system',
    label: 'Match my device',
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2.5" y="3.5" width="15" height="10" rx="1.5" />
        <path d="M7 17h6M10 13.5V17" />
      </svg>
    ),
  },
]

/**
 * Light, dark, or follow the operating system. Light is the default.
 * The choice is applied at once and kept in a cookie so the server renders the same theme next time.
 */
export function ThemeSwitch({ initial, className }: { initial: Theme; className?: string }) {
  const [theme, setTheme] = useState<Theme>(initial)
  const choose = (t: Theme) => {
    setTheme(t)
    document.documentElement.dataset.theme = t
    document.cookie = `${THEME_COOKIE}=${t}; path=/; max-age=31536000; samesite=lax`
  }
  return (
    <div role="radiogroup" aria-label="Theme" className={clsx('inline-flex rounded-md border border-line-strong bg-panel p-0.5', className)}>
      {OPTIONS.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={theme === o.value}
          aria-label={o.label}
          title={o.label}
          onClick={() => choose(o.value)}
          className={clsx('h-7 w-8 grid place-items-center rounded', theme === o.value ? 'bg-ink text-panel' : 'text-muted hover:text-ink')}
        >
          <span className="h-4 w-4 block">{o.icon}</span>
        </button>
      ))}
    </div>
  )
}
