'use client'

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="px-6 pt-[12vh] max-w-lg mx-auto">
      <h1 className="text-xl font-semibold">This page failed to load</h1>
      <p className="text-sm text-muted mt-2">
        The server hit an error. If it keeps happening, check that the database is reachable at <code className="font-mono">/api/health</code>.
        {error.digest && <> Reference: <code className="font-mono">{error.digest}</code></>}
      </p>
      <button className="btn-primary mt-6" onClick={reset}>Try again</button>
    </main>
  )
}
