import Link from 'next/link'
import { Wordmark } from '@/components/ui'

export default function NotFound() {
  return (
    <div className="min-h-dvh flex flex-col">
      <header className="px-6 py-5"><Wordmark /></header>
      <main className="flex-1 px-6 pt-[12vh] max-w-lg mx-auto w-full">
        <h1 className="text-xl font-semibold">Nothing here</h1>
        <p className="text-sm text-muted mt-2">This page doesn&apos;t exist, or you don&apos;t have access to it.</p>
        <Link href="/app" className="btn-primary mt-6">Go to your projects</Link>
      </main>
    </div>
  )
}
