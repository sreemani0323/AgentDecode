/**
 * USD per 1M tokens [input, output]. Matched by longest prefix of the lower-cased model id,
 * so dated variants ("gpt-4o-2024-08-06") resolve to their family. Customers can always send
 * cost_usd explicitly, which takes precedence.
 */
const PRICES: Record<string, [number, number]> = {
  // Anthropic
  'claude-opus-5': [15, 75],
  'claude-sonnet-5': [3, 15],
  'claude-haiku-5': [1, 5],
  'claude-fable-5': [3, 15],
  'claude-opus-4': [15, 75],
  'claude-sonnet-4': [3, 15],
  'claude-3-7-sonnet': [3, 15],
  'claude-3-5-sonnet': [3, 15],
  'claude-3-5-haiku': [0.8, 4],
  'claude-haiku-4': [1, 5],
  'claude-3-haiku': [0.25, 1.25],
  // OpenAI
  'gpt-4.1-nano': [0.1, 0.4],
  'gpt-4.1-mini': [0.4, 1.6],
  'gpt-4.1': [2, 8],
  'gpt-4o-mini': [0.15, 0.6],
  'gpt-4o': [2.5, 10],
  'gpt-5-nano': [0.05, 0.4],
  'gpt-5-mini': [0.25, 2],
  'gpt-5': [1.25, 10],
  'o4-mini': [1.1, 4.4],
  'o3-mini': [1.1, 4.4],
  'o3': [2, 8],
  'o1': [15, 60],
  'gpt-4-turbo': [10, 30],
  'gpt-3.5-turbo': [0.5, 1.5],
  // Google
  'gemini-2.5-pro': [1.25, 10],
  'gemini-2.5-flash': [0.3, 2.5],
  'gemini-2.0-flash': [0.1, 0.4],
  'gemini-1.5-pro': [1.25, 5],
  'gemini-1.5-flash': [0.075, 0.3],
  // Open models (typical hosted pricing)
  'llama-3.3-70b': [0.59, 0.79],
  'llama-3.1-8b': [0.05, 0.08],
  'mistral-large': [2, 6],
  'mistral-small': [0.2, 0.6],
  'deepseek-chat': [0.27, 1.1],
  'deepseek-reasoner': [0.55, 2.19],
}

const KEYS = Object.keys(PRICES).sort((a, b) => b.length - a.length)

export function priceFor(model: string | null | undefined): [number, number] | null {
  if (!model) return null
  // Strip provider prefixes such as "openai/gpt-4o" or "anthropic.claude-3-5-sonnet".
  const m = model.toLowerCase().replace(/^.*[/:]/, '').replace(/^(anthropic|openai|google)\./, '')
  const key = KEYS.find((k) => m.startsWith(k))
  return key ? PRICES[key] : null
}

export function estimateCost(model: string | null | undefined, inputTokens?: number | null, outputTokens?: number | null): number | null {
  const p = priceFor(model)
  if (!p || (inputTokens == null && outputTokens == null)) return null
  return ((inputTokens ?? 0) * p[0] + (outputTokens ?? 0) * p[1]) / 1_000_000
}
