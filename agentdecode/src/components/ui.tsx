import clsx from 'clsx'
import Link from 'next/link'
import type { IssueType, SpanKind, TraceStatus } from '@/db/schema'

/**
 * The mark: a recorder's trace line that kinks where something went wrong.
 * Ink, with one orange point: the only color in it is the thing we find.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={clsx('shrink-0', className)} aria-hidden="true">
      <rect x="1" y="1" width="22" height="22" rx="5" className="fill-ink" />
      <path d="M5 13h4l2-5 3 9 2-4h3" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="stroke-panel" />
      <circle cx="14" cy="17" r="2.2" className="fill-signal" />
    </svg>
  )
}

export function Wordmark({ href = '/' }: { href?: string }) {
  return (
    <Link href={href} className="flex items-center gap-2 text-[16px] font-bold text-ink">
      <Logo className="h-6 w-6" />
      AgentDecode
    </Link>
  )
}

type Status = TraceStatus | 'ok' | 'error'

/** Run / step status. Healthy is quiet gray; problems are orange; shape + word always, never color alone. */
export function StatusDot({ status, flagged, hideLabel }: { status: Status; flagged?: boolean; hideLabel?: boolean }) {
  const kind = status === 'error' ? 'failed' : status === 'running' ? 'running' : flagged ? 'flagged' : 'ok'
  const label = { failed: 'Failed', running: 'Running', flagged: 'Flagged', ok: 'Completed' }[kind]
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap" title={label}>
      <svg viewBox="0 0 12 12" className="h-3 w-3 shrink-0" aria-hidden="true">
        {kind === 'failed' && <path d="M6 1 11 10H1Z" className="fill-signal" />}
        {kind === 'flagged' && <circle cx="6" cy="6" r="4" className="fill-none stroke-signal" strokeWidth="2.4" />}
        {kind === 'running' && <circle cx="6" cy="6" r="3.5" className="fill-muted animate-pulse" />}
        {kind === 'ok' && <path d="m2.5 6.2 2.3 2.3 4.7-5" className="fill-none stroke-faint" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />}
      </svg>
      {hideLabel ? <span className="sr-only">{label}</span> : <span className={kind === 'failed' || kind === 'flagged' ? 'text-signal-ink font-semibold' : 'text-muted'}>{label}</span>}
    </span>
  )
}

export const KIND_LABEL: Record<SpanKind, string> = { agent: 'Agent', llm: 'LLM', tool: 'Tool', retrieval: 'Retrieval', chain: 'Step', other: 'Span' }

/** Span kind as a plain word: kinds are told apart by label, not by six competing hues. */
export function KindTag({ kind }: { kind: SpanKind }) {
  return <span className="text-[12px] font-semibold text-muted">{KIND_LABEL[kind] ?? kind}</span>
}

export const ISSUE_LABEL: Record<IssueType, string> = {
  exception: 'Error',
  tool_loop: 'Loop',
  runaway: 'Runaway run',
  empty_output: 'Empty answer',
  truncated: 'Cut off',
  slow_llm: 'Slow call',
  cost_spike: 'Expensive run',
  low_score: 'Low quality',
  false_success: 'False success',
}

/** What kind of problem this is. Orange because AgentDecode found it (DESIGN.md: color). */
export function IssueTypeTag({ type }: { type: IssueType }) {
  return (
    <span className="inline-flex items-center rounded px-1.5 h-[22px] text-[12px] font-semibold whitespace-nowrap shrink-0 border border-signal/50 text-signal-ink bg-signal/[0.07]">
      {ISSUE_LABEL[type] ?? type}
    </span>
  )
}

/** Download links for a list. Plain links: the browser saves the file, no script needed. */
export function ExportLinks({ base, label }: { base: string; label: string }) {
  return (
    <div className="flex items-center gap-1 text-[13px]" aria-label={`Download ${label}`} role="group">
      <span className="text-muted mr-1">Download</span>
      <a className="btn btn-ghost btn-sm" href={`${base}&format=csv`} download>CSV</a>
      <a className="btn btn-ghost btn-sm" href={`${base}&format=json`} download>JSON</a>
    </div>
  )
}

export function PageHeader({ title, description, actions }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 mb-6">
      <div className="min-w-0">
        <h1 className="text-[25px] leading-tight font-bold">{title}</h1>
        {description && <p className="text-[15px] text-muted mt-1.5 max-w-measure">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  )
}

/** Empty states are invitations to act: say what will appear here and how to make it appear. */
export function Empty({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="panel px-6 py-12">
      <div className="max-w-md mx-auto text-center">
        <p className="text-[17px] font-semibold">{title}</p>
        {children && <div className="text-[15px] text-muted mt-2">{children}</div>}
        {action && <div className="mt-6 flex flex-wrap justify-center gap-2">{action}</div>}
      </div>
    </div>
  )
}

/**
 * A headline number. Change is shown in words and only turns orange when it moves the bad way.
 * A good change is not celebrated with green; it just reads well.
 */
export function Stat({ label, value, delta, invert, hint }: { label: string; value: string; delta?: number | null; invert?: boolean; hint?: string }) {
  const show = delta != null && Number.isFinite(delta) && Math.abs(delta) >= 1
  const worse = show && (invert ? delta! > 0 : delta! < 0)
  return (
    <div className="px-5 py-4">
      <div className="text-[13px] font-semibold text-muted" title={hint}>
        {label}
      </div>
      <div className="mt-1 text-[28px] leading-none font-bold num">{value}</div>
      {show && (
        <div className={clsx('mt-1.5 text-[13px] num', worse ? 'text-signal-ink font-semibold' : 'text-muted')}>
          {Math.abs(Math.round(delta!))}% {delta! > 0 ? 'higher' : 'lower'} than the previous period
        </div>
      )}
    </div>
  )
}

/** Labeled facts. Replaces "a · b · c" strings: each value gets its own label. */
export function Facts({ items, className }: { items: { label: string; value: React.ReactNode; title?: string }[]; className?: string }) {
  return (
    <dl className={clsx('flex flex-wrap gap-x-8 gap-y-3', className)}>
      {items.map((i) => (
        <div key={i.label} title={i.title} className="min-w-0">
          <dt className="text-[12px] font-semibold text-muted">{i.label}</dt>
          <dd className="text-[15px] num truncate">{i.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Marks data that did not come from the user's agent. Example data must never pass for real data. */
export function ExampleBadge() {
  return (
    <span className="inline-flex items-center rounded border border-dashed border-line-strong px-1.5 h-[22px] text-[12px] font-semibold text-muted whitespace-nowrap">
      Example data
    </span>
  )
}
