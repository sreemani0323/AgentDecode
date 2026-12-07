import Link from 'next/link'
import { Wordmark } from '@/components/ui'

/*
 * Sign-in screens. Left: the form, nothing else competing with it.
 * Right (wide screens): what happens after you sign up, so there's no uncertainty about the next five minutes.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex flex-col">
        <header className="px-6 py-5">
          <Wordmark />
        </header>
        <main className="flex-1 flex items-start justify-center px-5 pt-[6vh] pb-16">
          <div className="w-full max-w-[24rem]">{children}</div>
        </main>
      </div>
      <aside className="hidden lg:flex flex-col justify-center border-l border-line bg-panel px-14">
        <div className="max-w-md">
          <h2 className="text-[20px] font-bold">After you sign up</h2>
          <ol className="mt-5 space-y-5 text-[15px]">
            {[
              ['Create an API key', 'One click. It’s shown once, then stored only as a hash.'],
              ['Send a test run', 'Copy one command. The screen confirms the moment your run arrives.'],
              ['Connect your agent', 'Python, TypeScript or OpenTelemetry. Problems start showing as issues on the first failing run.'],
            ].map(([t, d], i) => (
              <li key={t} className="grid grid-cols-[1.75rem_1fr] gap-3">
                <span className="h-7 w-7 rounded-full border border-line-strong grid place-items-center text-[13px] font-bold num" aria-hidden="true">{i + 1}</span>
                <div>
                  <p className="font-semibold">{t}</p>
                  <p className="text-muted">{d}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-8 text-[14px] text-muted border-t border-line pt-5">
            No marketing emails and no tracking. You can delete your account and all its data from the account page at any time.{' '}
            <Link href="/security" className="link">How your data is handled</Link>
          </p>
        </div>
      </aside>
    </div>
  )
}
