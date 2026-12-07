import { inArray, sql } from 'drizzle-orm'
import type { DB } from '@/db'
import { spans, traces } from '@/db/schema'
import { enqueue } from '../jobs'
import { estimateCost } from '../pricing'
import type { NormalizedBatch, NormalizedTraceMeta } from './types'

const metaRelease = (m?: Record<string, unknown>) => (typeof m?.release === 'string' && m.release.trim() ? m.release.trim().slice(0, 128) : undefined)

export interface IngestResult {
  traces: number
  spans: number
}

/**
 * Write a normalized batch in one transaction.
 *
 * Idempotent by design: traces are keyed by (project, trace_id) and spans by
 * (trace, span_id), so SDK retries, duplicate deliveries and out-of-order batches
 * (children before parents, start before end) all converge on the same state.
 * Trace aggregates are recomputed from spans rather than incremented, for the same reason.
 */
export async function writeBatch(db: DB, projectId: string, batch: NormalizedBatch): Promise<IngestResult> {
  if (batch.spans.length === 0 && batch.traces.length === 0) return { traces: 0, spans: 0 }

  // Deduplicate within the batch: last write wins.
  const spanMap = new Map<string, (typeof batch.spans)[number]>()
  for (const s of batch.spans) spanMap.set(`${s.traceId}\u0000${s.spanId}`, s)
  const uniqueSpans = [...spanMap.values()]

  const metas = new Map<string, NormalizedTraceMeta>()
  for (const s of uniqueSpans) if (!metas.has(s.traceId)) metas.set(s.traceId, { traceId: s.traceId })
  for (const t of batch.traces) metas.set(t.traceId, { ...metas.get(t.traceId), ...t })

  // Span attributes can carry the release too (e.g. set by a framework integration).
  const releaseFromSpans = new Map<string, string>()
  for (const s of uniqueSpans) {
    if (releaseFromSpans.has(s.traceId)) continue
    const r = s.attributes?.release ?? s.attributes?.['service.version'] ?? s.attributes?.['app.version']
    if (typeof r === 'string' && r.trim()) releaseFromSpans.set(s.traceId, r.trim().slice(0, 128))
  }

  const startByTrace = new Map<string, Date>()
  for (const s of uniqueSpans) {
    const cur = startByTrace.get(s.traceId)
    if (!cur || s.startedAt < cur) startByTrace.set(s.traceId, s.startedAt)
  }

  return db.transaction(async (tx) => {
    const now = new Date()
    const traceRows = [...metas.values()].map((m) => ({
      projectId,
      traceId: m.traceId,
      sessionId: m.sessionId ?? null,
      userId: m.userId ?? null,
      release: m.release ?? metaRelease(m.metadata) ?? releaseFromSpans.get(m.traceId) ?? null,
      startedAt: startByTrace.get(m.traceId) ?? now,
      overrides: {
        ...(m.name ? { name: m.name } : {}),
        ...(m.input !== undefined ? { input: m.input } : {}),
        ...(m.output !== undefined ? { output: m.output } : {}),
      },
      tags: m.tags ?? [],
      metadata: m.metadata ?? {},
    }))

    // Sort keys so concurrent batches touching the same traces lock rows in the same order.
    traceRows.sort((a, b) => (a.traceId < b.traceId ? -1 : 1))
    const upserted = await tx
      .insert(traces)
      .values(traceRows)
      .onConflictDoUpdate({
        target: [traces.projectId, traces.traceId],
        set: {
          sessionId: sql`coalesce(excluded.session_id, ${traces.sessionId})`,
          userId: sql`coalesce(excluded.user_id, ${traces.userId})`,
          release: sql`coalesce(excluded.release, ${traces.release})`,
          startedAt: sql`least(excluded.started_at, ${traces.startedAt})`,
          overrides: sql`${traces.overrides} || excluded.overrides`,
          tags: sql`case when cardinality(excluded.tags) > 0 then excluded.tags else ${traces.tags} end`,
          metadata: sql`${traces.metadata} || excluded.metadata`,
          updatedAt: sql`now()`,
        },
      })
      .returning({ id: traces.id, traceId: traces.traceId })

    const pkByTraceId = new Map(upserted.map((r) => [r.traceId, r.id]))

    if (uniqueSpans.length > 0) {
      const rows = uniqueSpans
        .map((s) => ({
          projectId,
          tracePk: pkByTraceId.get(s.traceId)!,
          spanId: s.spanId,
          parentSpanId: s.parentSpanId,
          name: s.name,
          kind: s.kind,
          status: s.status,
          statusMessage: s.statusMessage,
          startedAt: s.startedAt,
          endedAt: s.endedAt,
          durationMs: s.endedAt ? Math.max(0, s.endedAt.getTime() - s.startedAt.getTime()) : null,
          model: s.model,
          provider: s.provider,
          input: (s.input ?? null) as object | null,
          output: (s.output ?? null) as object | null,
          inputTokens: s.inputTokens,
          outputTokens: s.outputTokens,
          costUsd: s.costUsd ?? (s.kind === 'llm' ? estimateCost(s.model, s.inputTokens, s.outputTokens) : null),
          attributes: s.attributes ?? {},
        }))
        .sort((a, b) => (a.tracePk === b.tracePk ? (a.spanId < b.spanId ? -1 : 1) : a.tracePk < b.tracePk ? -1 : 1))

      // Chunk to stay well under Postgres' 65k bind-parameter limit.
      for (let i = 0; i < rows.length; i += 500) {
        await tx
          .insert(spans)
          .values(rows.slice(i, i + 500))
          .onConflictDoUpdate({
            target: [spans.tracePk, spans.spanId],
            set: {
              parentSpanId: sql`coalesce(excluded.parent_span_id, ${spans.parentSpanId})`,
              name: sql`excluded.name`,
              kind: sql`case when excluded.kind = 'other' then ${spans.kind} else excluded.kind end`,
              status: sql`excluded.status`,
              statusMessage: sql`coalesce(excluded.status_message, ${spans.statusMessage})`,
              startedAt: sql`excluded.started_at`,
              endedAt: sql`coalesce(excluded.ended_at, ${spans.endedAt})`,
              durationMs: sql`coalesce(excluded.duration_ms, ${spans.durationMs})`,
              model: sql`coalesce(excluded.model, ${spans.model})`,
              provider: sql`coalesce(excluded.provider, ${spans.provider})`,
              input: sql`coalesce(excluded.input, ${spans.input})`,
              output: sql`coalesce(excluded.output, ${spans.output})`,
              inputTokens: sql`coalesce(excluded.input_tokens, ${spans.inputTokens})`,
              outputTokens: sql`coalesce(excluded.output_tokens, ${spans.outputTokens})`,
              costUsd: sql`coalesce(excluded.cost_usd, ${spans.costUsd})`,
              attributes: sql`${spans.attributes} || excluded.attributes`,
            },
          })
      }
    }

    const pks = [...pkByTraceId.values()]
    await recomputeTraceAggregates(tx as unknown as DB, pks)

    // Transactional outbox: analysis is scheduled iff the data committed. Debounced per trace
    // because OTLP exporters and SDKs deliver one trace across several requests.
    for (const pk of pks) {
      await enqueue(tx, 'analyze_trace', { tracePk: pk }, { dedupeKey: `analyze:${pk}`, delayMs: 3_000, maxDelayMs: 30_000 })
    }
    await enqueue(tx, 'check_alerts', { projectId }, { dedupeKey: `alerts:${projectId}`, delayMs: 15_000, maxDelayMs: 60_000 })

    return { traces: pks.length, spans: uniqueSpans.length }
  })
}

/**
 * Derive trace-level fields from its spans. The root span (no parent, or a parent we never
 * received) decides name, status, timing and default input/output.
 */
export async function recomputeTraceAggregates(db: DB, tracePks: string[]) {
  if (tracePks.length === 0) return
  const pkList = sql.join(tracePks.map((p) => sql`${p}::uuid`), sql`, `)
  await db.execute(sql`
    with agg as (
      select s.trace_pk,
        count(*)::int as span_count,
        count(*) filter (where s.status = 'error')::int as error_count,
        count(*) filter (where s.kind = 'llm')::int as llm_calls,
        coalesce(sum(s.input_tokens), 0)::int as input_tokens,
        coalesce(sum(s.output_tokens), 0)::int as output_tokens,
        coalesce(sum(s.cost_usd), 0)::float8 as cost_usd,
        min(s.started_at) as started_at,
        max(s.ended_at) as max_ended_at,
        bool_and(s.ended_at is not null) as all_ended
      from spans s
      where s.trace_pk in (${pkList})
      group by s.trace_pk
    ),
    root as (
      select distinct on (s.trace_pk) s.trace_pk, s.name, s.status, s.ended_at, s.input, s.output
      from spans s
      where s.trace_pk in (${pkList})
        and (s.parent_span_id is null
             or not exists (select 1 from spans p where p.trace_pk = s.trace_pk and p.span_id = s.parent_span_id))
      order by s.trace_pk, (s.parent_span_id is null) desc, s.started_at asc
    )
    update traces t set
      span_count = agg.span_count,
      error_count = agg.error_count,
      llm_calls = agg.llm_calls,
      input_tokens = agg.input_tokens,
      output_tokens = agg.output_tokens,
      cost_usd = agg.cost_usd,
      started_at = least(t.started_at, agg.started_at),
      name = coalesce(t.overrides->>'name', root.name, ''),
      ended_at = case when root.ended_at is not null then greatest(root.ended_at, agg.max_ended_at) when agg.all_ended then agg.max_ended_at else null end,
      status = case
        when root.status = 'error' then 'error'
        when root.ended_at is not null or agg.all_ended then 'ok'
        else 'running' end,
      input = case when t.overrides ? 'input' then t.overrides->'input' else root.input end,
      output = case when t.overrides ? 'output' then t.overrides->'output' else root.output end,
      updated_at = now()
    from agg left join root on root.trace_pk = agg.trace_pk
    where t.id = agg.trace_pk`)
  await db.execute(sql`
    update traces set duration_ms = (extract(epoch from (ended_at - started_at)) * 1000)::int
    where ${inArray(traces.id, tracePks)} and ended_at is not null`)
}
