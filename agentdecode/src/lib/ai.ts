import 'server-only'
import { env } from './env'

/**
 * Minimal provider-agnostic JSON completion. Supports Anthropic and any OpenAI-compatible
 * endpoint (OpenAI, Groq, OpenRouter, Together, Ollama…). No SDK dependencies.
 */
export function aiEnabled() {
  const p = env.ai.provider
  return (p === 'anthropic' && !!env.ai.anthropicKey) || (p === 'openai' && !!env.ai.openaiKey)
}

export async function completeJson<T>(system: string, user: string, opts: { maxTokens?: number; timeoutMs?: number } = {}): Promise<{ data: T; model: string }> {
  const provider = env.ai.provider
  const model = env.ai.model
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 45_000)
  const maxTokens = opts.maxTokens ?? 1024
  let text: string

  if (provider === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': env.ai.anthropicKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        system: `${system}\n\nRespond with a single JSON object and nothing else.`,
        messages: [{ role: 'user', content: user }],
      }),
    })
    if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${(await res.text()).slice(0, 300)}`)
    const body = (await res.json()) as { content?: { type: string; text?: string }[] }
    text = (body.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
  } else if (provider === 'openai') {
    const res = await fetch(`${env.ai.openaiBaseUrl}/chat/completions`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.ai.openaiKey}` },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: `${system}\n\nRespond with a single JSON object.` },
          { role: 'user', content: user },
        ],
      }),
    })
    if (!res.ok) throw new Error(`OpenAI-compatible API ${res.status}: ${(await res.text()).slice(0, 300)}`)
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    text = body.choices?.[0]?.message?.content ?? ''
  } else {
    throw new Error('No AI provider configured. Set ANTHROPIC_API_KEY or OPENAI_API_KEY.')
  }

  return { data: parseJsonLoose<T>(text), model }
}

export function parseJsonLoose<T>(text: string): T {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  const candidate = fenced ? fenced[1] : text
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end <= start) throw new Error('Model did not return JSON')
  return JSON.parse(candidate.slice(start, end + 1)) as T
}

/** Render a value compactly for a prompt, bounded in size. */
export function brief(v: unknown, max = 1500): string {
  if (v === null || v === undefined) return '(none)'
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > max ? `${s.slice(0, max)}… [${s.length - max} more chars]` : s
}
