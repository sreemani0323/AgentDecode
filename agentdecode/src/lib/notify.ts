import 'server-only'
import { env } from './env'
import { log } from './log'

/** Send an email through Resend's HTTP API; in development without a key, log it instead. */
export async function sendEmail(to: string, subject: string, text: string): Promise<{ delivered: boolean; error?: string }> {
  if (!env.email.resendKey) {
    log.info('email.skipped (RESEND_API_KEY not set)', { to, subject, text: env.isProd ? undefined : text })
    return { delivered: false, error: 'Email is not configured (RESEND_API_KEY)' }
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${env.email.resendKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.email.from, to: [to], subject, text }),
    })
    if (!res.ok) return { delivered: false, error: `Resend ${res.status}: ${(await res.text()).slice(0, 200)}` }
    return { delivered: true }
  } catch (err) {
    return { delivered: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * POST a JSON payload to a webhook. Slack and Discord incoming webhooks render the `text`
 * / `content` fields directly; anything else receives the structured `event`.
 */
export async function sendWebhook(url: string, text: string, event: Record<string, unknown>): Promise<{ delivered: boolean; error?: string }> {
  if (!isSafeWebhookUrl(url)) return { delivered: false, error: 'Webhook URL must be a public https:// URL' }
  // A public name can still resolve to a private address (or be re-pointed later), so check what it resolves to now.
  if (!(await resolvesPublic(url))) return { delivered: false, error: 'Webhook host resolves to a private or internal address' }
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
      headers: { 'content-type': 'application/json', 'user-agent': 'AgentDecode-Alerts/1.0' },
      body: JSON.stringify({ text, content: text, event }),
    })
    if (!res.ok) return { delivered: false, error: `Webhook responded ${res.status}` }
    return { delivered: true }
  } catch (err) {
    return { delivered: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** True when every address the URL's host resolves to is public. */
export async function resolvesPublic(raw: string): Promise<boolean> {
  const host = new URL(raw).hostname.replace(/^\[|\]$/g, '')
  try {
    const { lookup } = await import('node:dns/promises')
    const addrs = await lookup(host, { all: true, verbatim: true })
    return addrs.length > 0 && addrs.every((a) => isPublicIp(a.address))
  } catch {
    return false
  }
}

export function isPublicIp(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    return !/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|22[4-9]\.|2[3-5]\d\.)/.test(v4)
  }
  const h = ip.toLowerCase()
  return !(h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h.startsWith('ff'))
}

/** Block obvious SSRF targets: non-https, localhost, and private/link-local IP literals. */
export function isSafeWebhookUrl(raw: string): boolean {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return process.env.ALLOW_HTTP_WEBHOOKS === 'true' && u.protocol === 'http:'
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')) return false
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h)) return false
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h === '::') return false
  return true
}
