import clsx from 'clsx'

type Msg = { role?: string; content?: unknown; tool_calls?: unknown; name?: string; parts?: unknown }

function asMessages(v: unknown): Msg[] | null {
  if (!Array.isArray(v) || v.length === 0) return null
  if (v.every((m) => m && typeof m === 'object' && typeof (m as Msg).role === 'string')) return v as Msg[]
  return null
}

function textOf(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const texts = content.map((p) => (typeof p === 'string' ? p : p && typeof p === 'object' && 'text' in p ? String((p as { text: unknown }).text) : null))
    if (texts.every((t) => t !== null)) return texts.join('\n')
  }
  return null
}

const ROLE: Record<string, string> = { user: 'User', assistant: 'Assistant', system: 'System prompt', tool: 'Tool result', function: 'Tool result' }

/** Render an LLM/tool payload: chat transcripts as messages, strings as text, the rest as JSON. */
export function Payload({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === '') return <p className="text-[14px] text-muted">Nothing recorded.</p>

  const truncated = value && typeof value === 'object' && (value as Record<string, unknown>)._truncated
  if (truncated) {
    const v = value as { _originalChars: number; preview: string }
    return (
      <div>
        <p className="text-[13px] text-muted mb-1.5">Shortened when stored. The original was {v._originalChars.toLocaleString()} characters.</p>
        <pre className="whitespace-pre-wrap break-words font-mono text-[13px] bg-sunk rounded-md border border-line p-3">{v.preview}</pre>
      </div>
    )
  }

  const single = value && typeof value === 'object' && !Array.isArray(value) && typeof (value as Msg).role === 'string' ? [value as Msg] : null
  const msgs = asMessages(value) ?? single
  if (msgs) {
    return (
      <ol className="space-y-2">
        {msgs.map((m, i) => {
          const text = textOf(m.content ?? m.parts)
          const extra = m.tool_calls ? { tool_calls: m.tool_calls } : !text && (m.content ?? m.parts) ? m.content ?? m.parts : null
          return (
            <li key={i} className={clsx('rounded-md border border-line px-3 py-2.5', m.role === 'user' ? 'bg-panel' : 'bg-sunk/70')}>
              <div className="text-[12px] font-semibold text-muted">{ROLE[m.role ?? ''] ?? m.role}{m.name ? ` (${m.name})` : ''}</div>
              {text ? <p className="mt-0.5 text-[14px] whitespace-pre-wrap break-words">{text}</p> : !extra && <p className="mt-0.5 text-[13px] text-muted">Empty</p>}
              {extra != null && <Json value={extra} className="mt-1" />}
            </li>
          )
        })}
      </ol>
    )
  }

  if (typeof value === 'string') return <p className="text-[14px] whitespace-pre-wrap break-words">{value}</p>
  return <Json value={value} />
}

export function Json({ value, className }: { value: unknown; className?: string }) {
  let text: string
  try {
    text = JSON.stringify(value, null, 2)
  } catch {
    text = String(value)
  }
  return <pre className={clsx('whitespace-pre-wrap break-words font-mono text-[13px] bg-sunk rounded-md border border-line p-3', className)}>{text}</pre>
}
