'use client'

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="px-6 pt-[12vh] max-w-lg mx-auto">
      <h1 className="text-[25px] leading-tight font-bold">This page couldn&apos;t load</h1>
      <p className="text-muted mt-2">
        The server ran into an error, and your data is unaffected. Try again; if it keeps happening and you run this server, check <code className="font-mono">/api/health</code> to see whether the database is reachable.
        {error.digest && <> Error reference: <code className="font-mono">{error.digest}</code>.</>}
      </p>
      <button className="btn-primary mt-6" onClick={reset}>Try again</button>
    </main>
  )
}
