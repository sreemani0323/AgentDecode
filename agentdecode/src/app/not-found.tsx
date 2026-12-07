import Link from 'next/link'
import { Wordmark } from '@/components/ui'

export default function NotFound() {
  return (
    <div className="min-h-dvh flex flex-col">
      <header className="px-6 py-5"><Wordmark /></header>
      <main className="flex-1 px-6 pt-[12vh] max-w-lg mx-auto w-full">
        <h1 className="text-[25px] leading-tight font-bold">Page not found</h1>
        <p className="text-muted mt-2">This address doesn&apos;t exist, or it belongs to a workspace you&apos;re not part of. If someone sent you the link, ask them to invite you to their workspace.</p>
        <Link href="/app" className="btn-primary mt-6">Go to your projects</Link>
      </main>
    </div>
  )
}
