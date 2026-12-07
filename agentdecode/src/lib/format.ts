export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null) return '—'
  if (ms < 1) return '<1ms'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`
  const m = Math.floor(ms / 60_000)
  const s = Math.round((ms % 60_000) / 1000)
  return `${m}m ${s}s`
}

export function fmtCost(usd: number | null | undefined): string {
  if (usd == null) return '—'
  if (usd === 0) return '$0'
  if (usd < 0.01) return `$${usd.toFixed(4)}`
  if (usd < 100) return `$${usd.toFixed(2)}`
  return `$${Math.round(usd).toLocaleString('en-US')}`
}

export function fmtNumber(n: number | null | undefined): string {
  if (n == null) return '—'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`
  return Math.round(n).toLocaleString('en-US')
}

export function fmtPct(n: number | null | undefined): string {
  if (n == null) return '—'
  return `${n < 10 && n > 0 ? n.toFixed(1) : Math.round(n)}%`
}

export function fmtRelative(d: Date | string | null | undefined, now = Date.now()): string {
  if (!d) return '—'
  const t = typeof d === 'string' ? new Date(d).getTime() : d.getTime()
  const s = Math.round((now - t) / 1000)
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`
  if (s < 30 * 86_400) return `${Math.round(s / 86_400)}d ago`
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export function fmtDateTime(d: Date | string | null | undefined): string {
  if (!d) return '—'
  return new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}

/** A short single-line preview of an arbitrary JSON payload. */
export function preview(v: unknown, max = 120): string {
  if (v == null) return ''
  let s: string
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v)
      return preview(parsed, max)
    } catch {
      s = v
    }
  } else if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    const pickText = (x: unknown): string | null => {
      if (typeof x === 'string') return x
      if (Array.isArray(x)) {
        const users = x.filter((m) => m && typeof m === 'object' && (m as Record<string, unknown>).role === 'user')
        const last = (users.length ? users : x)[(users.length ? users : x).length - 1]
        return last ? pickText(last) : null
      }
      if (x && typeof x === 'object') {
        const r = x as Record<string, unknown>
        for (const k of ['message', 'content', 'text', 'query', 'question', 'input', 'prompt']) {
          const t = pickText(r[k])
          if (t) return t
        }
      }
      return null
    }
    s = pickText(o) ?? JSON.stringify(v)
  } else s = String(v)
  s = s.replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}
