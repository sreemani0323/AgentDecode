/** Runs wire-format spans through the real parser and detectors, as the server does after an upload. */
import { detect, type DetectorSpan } from '@/lib/detectors'
import { parseNativeBatch } from '@/lib/ingest/native'
import { estimateCost } from '@/lib/pricing'

export function runDetectors(wire: Record<string, unknown>[]) {
  const p = parseNativeBatch({ spans: wire })
  if (!p.ok) throw new Error(p.error)
  const rows: DetectorSpan[] = p.batch.spans
    .slice()
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
    .map((s) => ({
      spanId: s.spanId,
      parentSpanId: s.parentSpanId,
      name: s.name,
      kind: s.kind,
      status: s.status,
      statusMessage: s.statusMessage,
      durationMs: s.endedAt ? Math.max(0, s.endedAt.getTime() - s.startedAt.getTime()) : null,
      endedAt: s.endedAt,
      model: s.model,
      input: s.input,
      output: s.output,
      costUsd: s.costUsd ?? (s.kind === 'llm' ? estimateCost(s.model, s.inputTokens, s.outputTokens) : null),
      outputTokens: s.outputTokens,
      attributes: s.attributes,
    }))
  const cost = rows.reduce((t, s) => t + (s.costUsd ?? 0), 0)
  return new Set(detect(rows, {}, cost).map((f) => f.type))
}
