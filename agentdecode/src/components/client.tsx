'use client'

import clsx from 'clsx'
import { useRouter } from 'next/navigation'
import { useEffect, useState, useTransition } from 'react'
import { useFormStatus } from 'react-dom'

type Result = { error?: string; ok?: string; secret?: string } | undefined

/** Submit button that shows progress while its form's server action runs. */
export function Submit({ children, pendingText, className = 'btn-primary', disabled }: { children: React.ReactNode; pendingText?: string; className?: string; disabled?: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className={className} disabled={pending || disabled} aria-busy={pending}>
      {pending ? (pendingText ?? 'Working…') : children}
    </button>
  )
}

export function FormMessage({ state }: { state: Result }) {
  if (!state?.error && !state?.ok) return null
  return (
    <p role={state.error ? 'alert' : 'status'} className={clsx('text-sm', state.error ? 'text-err' : 'text-ok')}>
      {state.error ?? state.ok}
    </p>
  )
}

/** Button that calls a server action (bound with its arguments) and reports the outcome inline. */
export function ActionButton({
  action,
  children,
  pendingText,
  className = 'btn-secondary',
  confirm,
  showResult = true,
}: {
  action: () => Promise<Result>
  children: React.ReactNode
  pendingText?: string
  className?: string
  confirm?: string
  showResult?: boolean
}) {
  const [pending, start] = useTransition()
  const [result, setResult] = useState<Result>()
  const router = useRouter()
  useEffect(() => {
    if (!result?.ok) return
    const t = setTimeout(() => setResult(undefined), 4000)
    return () => clearTimeout(t)
  }, [result])
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        className={className}
        disabled={pending}
        aria-busy={pending}
        onClick={() => {
          if (confirm && !window.confirm(confirm)) return
          start(async () => {
            const r = await action()
            setResult(r)
            router.refresh()
          })
        }}
      >
        {pending ? (pendingText ?? 'Working…') : children}
      </button>
      {showResult && result && (
        <span role={result.error ? 'alert' : 'status'} className={clsx('text-xs', result.error ? 'text-err' : 'text-ok')}>
          {result.error ?? result.ok}
        </span>
      )}
    </span>
  )
}

export function CopyButton({ value, label = 'Copy', className = 'btn-secondary' }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } catch {
          /* clipboard blocked; the value is still selectable */
        }
      }}
    >
      {copied ? 'Copied' : label}
    </button>
  )
}

export function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  return (
    <div className="relative group rounded-lg border border-line bg-sunk">
      {lang && <div className="px-3 pt-2 text-2xs text-faint">{lang}</div>}
      <pre className="overflow-x-auto px-3 py-2.5 text-[12.5px] leading-relaxed font-mono text-ink">
        <code>{code}</code>
      </pre>
      <div className="absolute right-2 top-2 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
        <CopyButton value={code} className="btn-secondary h-7 px-2 text-xs" />
      </div>
    </div>
  )
}

export function Tabs({ tabs }: { tabs: { id: string; label: string; content: React.ReactNode }[] }) {
  const [active, setActive] = useState(tabs[0]?.id)
  return (
    <div>
      <div role="tablist" className="flex gap-1 border-b border-line mb-3">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={active === t.id}
            onClick={() => setActive(t.id)}
            className={clsx('px-3 h-8 text-sm -mb-px border-b-2', active === t.id ? 'border-ink text-ink font-medium' : 'border-transparent text-muted hover:text-ink')}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div key={t.id} role="tabpanel" hidden={active !== t.id}>
          {t.content}
        </div>
      ))}
    </div>
  )
}
