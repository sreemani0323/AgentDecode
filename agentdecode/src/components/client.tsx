'use client'

import clsx from 'clsx'
import { useRouter } from 'next/navigation'
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, useTransition } from 'react'
import { useFormStatus } from 'react-dom'

export type Result = { error?: string; ok?: string; secret?: string } | undefined

// ─── Toasts ─────────────────────────────────────────────────────────────────
// Only for confirming something the user just did (DESIGN.md: timing). Errors are never toasts.

type Toast = { id: number; message: string; undo?: () => void | Promise<unknown> }
const ToastCtx = createContext<(t: Omit<Toast, 'id'>) => void>(() => {})

export function useToast() {
  return useContext(ToastCtx)
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const push = useCallback((t: Omit<Toast, 'id'>) => {
    // One at a time: a new confirmation replaces the previous one instead of stacking.
    setToasts([{ ...t, id: Date.now() + Math.random() }])
  }, [])
  const dismiss = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), [])
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div aria-live="polite" role="status" className="fixed bottom-4 left-4 right-4 sm:right-auto z-50 flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <ToastItem key={t.id} toast={t} onDone={() => dismiss(t.id)} />
        ))}
      </div>
    </ToastCtx.Provider>
  )
}

function ToastItem({ toast, onDone }: { toast: Toast; onDone: () => void }) {
  const [paused, setPaused] = useState(false)
  // 5 s + ~30 ms per word; 8 s when there is an Undo to reach for.
  const total = toast.undo ? 8000 : 5000 + toast.message.split(/\s+/).length * 30
  const left = useRef(total)
  useEffect(() => {
    if (paused) return
    const started = Date.now()
    const t = setTimeout(onDone, left.current)
    return () => {
      clearTimeout(t)
      left.current -= Date.now() - started
    }
  }, [paused, onDone])
  return (
    <div
      className="toast-in pointer-events-auto flex items-center gap-4 rounded-lg bg-ink text-panel pl-4 pr-2 py-2 shadow-lg shadow-black/10 max-w-md"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className="text-[14px] py-1">{toast.message}</span>
      <span className="ml-auto flex items-center">
        {toast.undo && (
          <button
            type="button"
            className="h-8 px-2.5 rounded text-[14px] font-semibold underline underline-offset-2 hover:bg-panel/10"
            onClick={async () => {
              onDone()
              await toast.undo?.()
            }}
          >
            Undo
          </button>
        )}
        <button type="button" aria-label="Dismiss" className="h-8 w-8 rounded text-panel/70 hover:text-panel hover:bg-panel/10" onClick={onDone}>
          ×
        </button>
      </span>
    </div>
  )
}

// ─── Confirm dialog ─────────────────────────────────────────────────────────
// For destroying things only. Names the exact thing and the consequence; the button repeats the verb.

export type Confirm = { title: string; body: React.ReactNode; action: string }

function ConfirmDialog({ confirm, open, onClose, onConfirm }: { confirm: Confirm; open: boolean; onClose: () => void; onConfirm: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className="m-auto w-[min(440px,calc(100vw-2rem))] rounded-lg border border-line bg-panel text-ink p-0 shadow-xl"
    >
      <div className="p-5">
        <h2 id={titleId} className="text-[17px] font-bold">
          {confirm.title}
        </h2>
        <div className="mt-2 text-[15px] text-muted">{confirm.body}</div>
      </div>
      <div className="flex justify-end gap-2 px-5 pb-5">
        <button type="button" className="btn-secondary" onClick={onClose} autoFocus>
          Cancel
        </button>
        <button type="button" className="btn-danger" onClick={onConfirm}>
          {confirm.action}
        </button>
      </div>
    </dialog>
  )
}

// ─── Buttons ────────────────────────────────────────────────────────────────

/** Submit button that says what is happening while its form's server action runs. */
export function Submit({ children, pendingText, className = 'btn-primary', disabled }: { children: React.ReactNode; pendingText?: string; className?: string; disabled?: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className={className} disabled={pending || disabled} aria-busy={pending}>
      {pending ? (pendingText ?? 'Working…') : children}
    </button>
  )
}

/** Inline form outcome. Errors stay until the next attempt; they're next to the thing that failed. */
export function FormMessage({ state }: { state: Result }) {
  if (!state?.error && !state?.ok) return null
  return (
    <p role={state.error ? 'alert' : 'status'} className={clsx('text-[14px]', state.error ? 'text-danger font-semibold' : 'text-ok')}>
      {state.error ?? state.ok}
    </p>
  )
}

/** Shows a confirmation toast when a form action succeeds, instead of an inline line that lingers. */
export function useToastOnSuccess(state: Result) {
  const toast = useToast()
  useEffect(() => {
    if (state?.ok && !state.secret) toast({ message: state.ok })
  }, [state, toast])
}

/**
 * Button that runs a server action. Success → toast (with Undo when the action is reversible).
 * Failure → inline error that stays. Destructive actions pass `confirm` to ask first.
 */
export function ActionButton({
  action,
  undo,
  children,
  pendingText,
  className = 'btn-secondary',
  confirm,
}: {
  action: () => Promise<Result>
  undo?: () => Promise<Result>
  children: React.ReactNode
  pendingText?: string
  className?: string
  confirm?: Confirm
}) {
  const [pending, start] = useTransition()
  const [error, setError] = useState<string>()
  const [asking, setAsking] = useState(false)
  const router = useRouter()
  const toast = useToast()

  const run = () =>
    start(async () => {
      setError(undefined)
      const r = await action()
      if (r?.error) setError(r.error)
      else if (r?.ok)
        toast({
          message: r.ok,
          undo: undo
            ? async () => {
                await undo()
                router.refresh()
              }
            : undefined,
        })
      router.refresh()
    })

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" className={className} disabled={pending} aria-busy={pending} onClick={() => (confirm ? setAsking(true) : run())}>
        {pending ? (pendingText ?? 'Working…') : children}
      </button>
      {error && (
        <span role="alert" className="text-[13px] text-danger font-semibold max-w-xs">
          {error}
        </span>
      )}
      {confirm && (
        <ConfirmDialog
          confirm={confirm}
          open={asking}
          onClose={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false)
            run()
          }}
        />
      )}
    </span>
  )
}

export function CopyButton({ value, label = 'Copy', className = 'btn-secondary btn-sm' }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className={className}
      aria-live="polite"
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

export function CodeBlock({ code, lang, className }: { code: string; lang?: string; className?: string }) {
  return (
    <div className={clsx('relative rounded-lg border border-line bg-sunk', className)}>
      {lang && <div className="px-4 pt-2.5 text-[12px] font-semibold text-muted">{lang}</div>}
      <pre className="overflow-x-auto px-4 py-3 pr-20 text-[13px] leading-relaxed font-mono text-ink">
        <code>{code}</code>
      </pre>
      <div className="absolute right-2 top-2">
        <CopyButton value={code} />
      </div>
    </div>
  )
}

export function Tabs({ tabs, label }: { tabs: { id: string; label: string; content: React.ReactNode }[]; label?: string }) {
  const [active, setActive] = useState(tabs[0]?.id)
  const base = useId()
  return (
    <div>
      <div role="tablist" aria-label={label} className="flex gap-1 border-b border-line mb-3 overflow-x-auto">
        {tabs.map((t, i) => (
          <button
            key={t.id}
            id={`${base}-${t.id}`}
            role="tab"
            type="button"
            aria-selected={active === t.id}
            aria-controls={`${base}-${t.id}-panel`}
            tabIndex={active === t.id ? 0 : -1}
            onClick={() => setActive(t.id)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
              const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]
              setActive(next.id)
              document.getElementById(`${base}-${next.id}`)?.focus()
            }}
            className={clsx('px-3 h-9 text-[14px] -mb-px border-b-2 whitespace-nowrap', active === t.id ? 'border-ink text-ink font-semibold' : 'border-transparent text-muted hover:text-ink')}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div key={t.id} id={`${base}-${t.id}-panel`} role="tabpanel" aria-labelledby={`${base}-${t.id}`} hidden={active !== t.id}>
          {t.content}
        </div>
      ))}
    </div>
  )
}
