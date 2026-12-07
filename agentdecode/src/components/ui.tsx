import clsx from 'clsx'
import Link from 'next/link'
import type { IssueType, SpanKind, TraceStatus } from '@/db/schema'

export function Logo({ className }: { className?: string }) {
  // A waterfall of three spans with the third one flagged: the product in one glyph.
  return (
    <svg viewBox="0 0 24 24" className={clsx('shrink-0', className)} aria-hidden="true">
      <rect x="2" y="4" width="20" height="3.2" rx="1.2" className="fill-ink" />
      <rect x="6" y="10.4" width="11" height="3.2" rx="1.2" className="fill-ink/55" />
      <rect x="10" y="16.8" width="9" height="3.2" rx="1.2" className="fill-signal" />
    </svg>
  )
}

export function Wordmark({ href = '/' }: { href?: string }) {
  return (
    <Link href={href} className="flex items-center gap-2 font-semibold tracking-tight text-ink">
      <Logo className="h-5 w-5" />
      AgentDecode
    </Link>
  )
}

export function StatusDot({ status, flagged }: { status: TraceStatus | 'ok' | 'error'; flagged?: boolean }) {
  const label = status === 'error' ? 'Failed' : status === 'running' ? 'Running' : flagged ? 'Flagged' : 'Succeeded'
  return (
    <span className="inline-flex items-center gap-1.5 text-xs" title={label}>
      <span
        className={clsx(
          'h-2 w-2 rounded-full',
          status === 'error' && 'bg-err',
          status === 'running' && 'bg-k-agent animate-pulse',
          status === 'ok' && (flagged ? 'bg-signal' : 'bg-ok'),
        )}
      />
      <span className="text-muted">{label}</span>
    </span>
  )
}

export const KIND_LABEL: Record<SpanKind, string> = { agent: 'Agent', llm: 'LLM', tool: 'Tool', retrieval: 'Retrieval', chain: 'Step', other: 'Span' }

const kindBg: Record<SpanKind, string> = {
  agent: 'bg-k-agent',
  llm: 'bg-k-llm',
  tool: 'bg-k-tool',
  retrieval: 'bg-k-retrieval',
  chain: 'bg-k-chain',
  other: 'bg-k-other',
}
const kindText: Record<SpanKind, string> = {
  agent: 'text-k-agent',
  llm: 'text-k-llm',
  tool: 'text-k-tool',
  retrieval: 'text-k-retrieval',
  chain: 'text-k-chain',
  other: 'text-k-other',
}
export const kindClass = (k: SpanKind) => ({ bg: kindBg[k] ?? kindBg.other, text: kindText[k] ?? kindText.other })

export function KindTag({ kind }: { kind: SpanKind }) {
  return <span className={clsx('text-2xs font-medium', kindText[kind])}>{KIND_LABEL[kind]}</span>
}

export const ISSUE_LABEL: Record<IssueType, string> = {
  exception: 'Error',
  tool_loop: 'Loop',
  runaway: 'Runaway',
  empty_output: 'Empty answer',
  truncated: 'Truncated',
  slow_llm: 'Slow call',
  cost_spike: 'Expensive',
  low_score: 'Low quality',
}

export function IssueTypeTag({ type }: { type: IssueType }) {
  const isErr = type === 'exception'
  return (
    <span
      className={clsx(
        'inline-flex items-center rounded px-1.5 h-5 text-2xs font-medium border whitespace-nowrap shrink-0',
        isErr ? 'border-err/30 text-err bg-err/5' : 'border-signal/40 text-signal-ink bg-signal/10',
      )}
    >
      {ISSUE_LABEL[type] ?? type}
    </span>
  )
}

export function PageHeader({ title, description, actions }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 mb-6">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="text-sm text-muted mt-1 max-w-2xl">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  )
}

export function Empty({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="panel px-6 py-12 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="text-sm text-muted mt-1.5 max-w-md mx-auto">{children}</div>}
      {action && <div className="mt-5 flex justify-center gap-2">{action}</div>}
    </div>
  )
}

export function Stat({ label, value, delta, invert, hint }: { label: string; value: string; delta?: number | null; invert?: boolean; hint?: string }) {
  const good = delta == null ? null : invert ? delta < 0 : delta > 0
  return (
    <div className="px-4 py-3.5">
      <div className="text-xs text-muted" title={hint}>
        {label}
      </div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="text-2xl font-semibold tracking-tight num">{value}</span>
        {delta != null && Number.isFinite(delta) && Math.abs(delta) >= 1 && (
          <span className={clsx('text-xs num', good ? 'text-ok' : 'text-err')}>
            {delta > 0 ? '▲' : '▼'} {Math.abs(Math.round(delta))}%
          </span>
        )}
      </div>
    </div>
  )
}
