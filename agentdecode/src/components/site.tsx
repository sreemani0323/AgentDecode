import Link from 'next/link'
import { getUser } from '@/lib/auth'
import { getTheme } from '@/lib/theme'
import { ThemeSwitch } from './theme'
import { Wordmark } from './ui'

export const GITHUB = 'https://github.com/sreemani0323/AgentDecode'
export const GITHUB_SRC = `${GITHUB}/blob/main/agentdecode`

/** Public-page header. One primary action (create account, or open the app when signed in). */
export async function SiteHeader() {
  const user = await getUser()
  return (
    <header className="border-b border-line bg-bg/90 backdrop-blur sticky top-0 z-20">
      <div className="mx-auto max-w-6xl px-5 h-16 flex items-center gap-6">
        <Wordmark />
        <nav aria-label="Main" className="hidden md:flex items-center gap-1 text-[14px]">
          <Link href="/#how-it-works" className="btn-ghost">How it works</Link>
          <Link href="/docs" className="btn-ghost">Docs</Link>
          <Link href="/security" className="btn-ghost">Security</Link>
          <a href={GITHUB} className="btn-ghost">Source code</a>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          {user ? (
            <Link href="/app" className="btn-primary">Open dashboard</Link>
          ) : (
            <>
              <Link href="/login" className="btn-ghost">Log in</Link>
              <Link href="/signup" className="btn-primary">Create account</Link>
            </>
          )}
        </div>
      </div>
    </header>
  )
}

export async function SiteFooter() {
  const theme = await getTheme()
  return (
    <footer className="border-t border-line mt-24">
      <div className="mx-auto max-w-6xl px-5 py-10 grid gap-8 sm:grid-cols-[1fr_auto_auto_auto] text-[14px]">
        <div className="max-w-xs">
          <Wordmark />
          <p className="text-muted mt-3">Records what your AI agents do and finds the failures they don&apos;t report. Open source under the MIT license.</p>
          <ThemeSwitch initial={theme} className="mt-4" />
        </div>
        <FooterCol title="Product" links={[['How it works', '/#how-it-works'], ['Docs', '/docs'], ['Create account', '/signup']]} />
        <FooterCol title="Trust" links={[['Security and data', '/security'], ['Service status', '/api/health'], ['License (MIT)', `${GITHUB}/blob/main/LICENSE`]]} />
        <FooterCol title="Code" links={[['GitHub repository', GITHUB], ['Python SDK', `${GITHUB}/tree/main/sdks/python`], ['TypeScript SDK', `${GITHUB}/tree/main/sdks/typescript`]]} />
      </div>
    </footer>
  )
}

function FooterCol({ title, links }: { title: string; links: [string, string][] }) {
  return (
    <div>
      <h2 className="font-semibold">{title}</h2>
      <ul className="mt-2 space-y-1.5">
        {links.map(([label, href]) => (
          <li key={href}>
            {href.startsWith('http') ? (
              <a href={href} className="text-muted hover:text-ink">{label}</a>
            ) : (
              <Link href={href} className="text-muted hover:text-ink">{label}</Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
