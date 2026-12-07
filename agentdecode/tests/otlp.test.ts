import { describe, expect, it } from 'vitest'
import { parseOtlp } from '@/lib/ingest/otlp'
import { decodeOtlpProtobuf } from '@/lib/ingest/otlp-proto'
import { parseNativeBatch } from '@/lib/ingest/native'
import { estimateCost } from '@/lib/pricing'

const kv = (key: string, v: string | number) => ({ key, value: typeof v === 'string' ? { stringValue: v } : { intValue: String(v) } })

describe('OTLP JSON mapping', () => {
  it('maps GenAI semantic conventions', () => {
    const res = parseOtlp({
      resourceSpans: [{
        resource: { attributes: [kv('service.name', 'support-bot')] },
        scopeSpans: [{ spans: [{
          traceId: '5b8efff798038103d269b633813fc60c', spanId: 'eee19b7ec3c1b174', parentSpanId: 'aaa19b7ec3c1b174',
          name: 'chat gpt-4o', startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000001500000000',
          attributes: [kv('gen_ai.operation.name', 'chat'), kv('gen_ai.request.model', 'gpt-4o'), kv('gen_ai.usage.input_tokens', 120), kv('gen_ai.usage.output_tokens', 30),
            kv('gen_ai.input.messages', JSON.stringify([{ role: 'user', content: 'hi' }])), kv('session.id', 'conv-1')],
          status: { code: 0 },
        }] }],
      }],
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const s = res.batch.spans[0]
    expect(s.kind).toBe('llm')
    expect(s.model).toBe('gpt-4o')
    expect(s.inputTokens).toBe(120)
    expect(s.input).toEqual([{ role: 'user', content: 'hi' }])
    expect(s.endedAt!.getTime() - s.startedAt.getTime()).toBe(1500)
    expect(res.batch.traces[0].sessionId).toBe('conv-1')
  })

  it('maps OpenInference tool spans and exception events', () => {
    const res = parseOtlp({ resourceSpans: [{ scopeSpans: [{ spans: [{
      traceId: '5b8efff798038103d269b633813fc60c', spanId: 'bbb19b7ec3c1b174', name: 'lookup',
      startTimeUnixNano: 1700000000000000000, attributes: [kv('openinference.span.kind', 'TOOL'), kv('input.value', '{"q":1}')],
      events: [{ name: 'exception', attributes: [kv('exception.type', 'ValueError'), kv('exception.message', 'bad q')] }],
    }] }] }] })
    if (!res.ok) throw new Error(res.error)
    expect(res.batch.spans[0]).toMatchObject({ kind: 'tool', status: 'error', statusMessage: 'ValueError: bad q', input: { q: 1 } })
  })

  it('rejects a body that is not OTLP', () => {
    expect(parseOtlp({ foo: 1 }).ok).toBe(false)
  })
})

// Tiny protobuf encoder for the test fixture.
const varint = (n: bigint) => { const out: number[] = []; do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b) } while (n); return out }
const tag = (f: number, w: number) => varint(BigInt((f << 3) | w))
const ld = (f: number, bytes: number[]) => [...tag(f, 2), ...varint(BigInt(bytes.length)), ...bytes]
const str = (f: number, s: string) => ld(f, [...Buffer.from(s)])
const fixed64 = (f: number, n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return [...tag(f, 1), ...b] }

describe('OTLP protobuf decoding', () => {
  it('decodes spans to the JSON shape', () => {
    const anyStr = (s: string) => str(1, s)
    const keyValue = (k: string, v: string) => [...str(1, k), ...ld(2, anyStr(v))]
    const span = [
      ...ld(1, [...Buffer.from('5b8efff798038103d269b633813fc60c', 'hex')]),
      ...ld(2, [...Buffer.from('eee19b7ec3c1b174', 'hex')]),
      ...str(5, 'call tool'),
      ...fixed64(7, 1700000000000000000n),
      ...fixed64(8, 1700000000250000000n),
      ...ld(9, keyValue('gen_ai.tool.name', 'search')),
      ...ld(15, [...str(2, 'boom'), ...tag(3, 0), ...varint(2n)]),
    ]
    const msg = ld(1, [...ld(2, ld(2, span))])
    const decoded = decodeOtlpProtobuf(new Uint8Array(msg))
    const res = parseOtlp(decoded)
    if (!res.ok) throw new Error(res.error)
    expect(res.batch.spans[0]).toMatchObject({ traceId: '5b8efff798038103d269b633813fc60c', spanId: 'eee19b7ec3c1b174', kind: 'tool', status: 'error', statusMessage: 'boom' })
  })
})

describe('native batch validation', () => {
  it('accepts epoch seconds and ISO times; rejects bad payloads', () => {
    const ok = parseNativeBatch({ spans: [{ trace_id: 't', span_id: 's', name: 'n', start_time: 1700000000, end_time: '2023-11-14T22:13:21Z' }] })
    expect(ok.ok).toBe(true)
    expect(parseNativeBatch({ spans: [] }).ok).toBe(false)
    expect(parseNativeBatch({ spans: [{ trace_id: 't', span_id: 's', name: 'n', start_time: 'yesterday' }] }).ok).toBe(false)
  })
})

describe('pricing', () => {
  it('matches dated and provider-prefixed model ids', () => {
    expect(estimateCost('gpt-4o-2024-08-06', 1_000_000, 0)).toBe(2.5)
    expect(estimateCost('openai/gpt-4o-mini', 0, 1_000_000)).toBeCloseTo(0.6)
    expect(estimateCost('unknown-model', 10, 10)).toBeNull()
  })
})
