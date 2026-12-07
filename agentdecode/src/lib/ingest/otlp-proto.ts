/**
 * Minimal decoder for OTLP ExportTraceServiceRequest protobuf (http/protobuf), producing the
 * same object shape as OTLP JSON so one mapper handles both. Python's OTLP HTTP exporter only
 * speaks protobuf, so this matters for the Python ecosystem. Unknown fields are skipped.
 */

class Reader {
  pos = 0
  constructor(private buf: Uint8Array) {}
  get done() {
    return this.pos >= this.buf.length
  }
  varint(): bigint {
    let result = 0n
    let shift = 0n
    for (;;) {
      if (this.pos >= this.buf.length) throw new Error('Truncated varint')
      const b = this.buf[this.pos++]
      result |= BigInt(b & 0x7f) << shift
      if ((b & 0x80) === 0) return result
      shift += 7n
      if (shift > 70n) throw new Error('Varint too long')
    }
  }
  fixed64(): bigint {
    if (this.pos + 8 > this.buf.length) throw new Error('Truncated fixed64')
    const v = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 8).getBigUint64(0, true)
    this.pos += 8
    return v
  }
  double(): number {
    if (this.pos + 8 > this.buf.length) throw new Error('Truncated double')
    const v = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 8).getFloat64(0, true)
    this.pos += 8
    return v
  }
  bytes(): Uint8Array {
    const len = Number(this.varint())
    if (this.pos + len > this.buf.length) throw new Error('Truncated length-delimited field')
    const out = this.buf.subarray(this.pos, this.pos + len)
    this.pos += len
    return out
  }
  skip(wire: number) {
    if (wire === 0) this.varint()
    else if (wire === 1) this.pos += 8
    else if (wire === 2) this.bytes()
    else if (wire === 5) this.pos += 4
    else throw new Error(`Unsupported wire type ${wire}`)
  }
  *fields(): Generator<[number, number]> {
    while (!this.done) {
      const tag = Number(this.varint())
      yield [tag >>> 3, tag & 7]
    }
  }
}

const utf8 = new TextDecoder()
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')

type Json = Record<string, unknown>

function anyValue(buf: Uint8Array): Json {
  const r = new Reader(buf)
  for (const [f, w] of r.fields()) {
    if (f === 1 && w === 2) return { stringValue: utf8.decode(r.bytes()) }
    if (f === 2 && w === 0) return { boolValue: r.varint() !== 0n }
    if (f === 3 && w === 0) return { intValue: BigInt.asIntN(64, r.varint()).toString() }
    if (f === 4 && w === 1) return { doubleValue: r.double() }
    if (f === 5 && w === 2) return { arrayValue: { values: repeated(r.bytes(), anyValue) } }
    if (f === 6 && w === 2) return { kvlistValue: { values: repeated(r.bytes(), keyValue) } }
    if (f === 7 && w === 2) return { bytesValue: Buffer.from(r.bytes()).toString('base64') }
    r.skip(w)
  }
  return {}
}

/** Decode a message whose field 1 is `repeated T`. */
function repeated(buf: Uint8Array, decode: (b: Uint8Array) => Json): Json[] {
  const r = new Reader(buf)
  const out: Json[] = []
  for (const [f, w] of r.fields()) {
    if (f === 1 && w === 2) out.push(decode(r.bytes()))
    else r.skip(w)
  }
  return out
}

function keyValue(buf: Uint8Array): Json {
  const r = new Reader(buf)
  const kv: Json = {}
  for (const [f, w] of r.fields()) {
    if (f === 1 && w === 2) kv.key = utf8.decode(r.bytes())
    else if (f === 2 && w === 2) kv.value = anyValue(r.bytes())
    else r.skip(w)
  }
  return kv
}

function event(buf: Uint8Array): Json {
  const r = new Reader(buf)
  const e: Json = { attributes: [] }
  for (const [f, w] of r.fields()) {
    if (f === 1 && w === 1) e.timeUnixNano = r.fixed64().toString()
    else if (f === 2 && w === 2) e.name = utf8.decode(r.bytes())
    else if (f === 3 && w === 2) (e.attributes as Json[]).push(keyValue(r.bytes()))
    else r.skip(w)
  }
  return e
}

function status(buf: Uint8Array): Json {
  const r = new Reader(buf)
  const s: Json = {}
  for (const [f, w] of r.fields()) {
    if (f === 2 && w === 2) s.message = utf8.decode(r.bytes())
    else if (f === 3 && w === 0) s.code = Number(r.varint())
    else r.skip(w)
  }
  return s
}

function span(buf: Uint8Array): Json {
  const r = new Reader(buf)
  const s: Json = { attributes: [], events: [] }
  for (const [f, w] of r.fields()) {
    if (f === 1 && w === 2) s.traceId = hex(r.bytes())
    else if (f === 2 && w === 2) s.spanId = hex(r.bytes())
    else if (f === 4 && w === 2) s.parentSpanId = hex(r.bytes())
    else if (f === 5 && w === 2) s.name = utf8.decode(r.bytes())
    else if (f === 6 && w === 0) s.kind = Number(r.varint())
    else if (f === 7 && w === 1) s.startTimeUnixNano = r.fixed64().toString()
    else if (f === 8 && w === 1) s.endTimeUnixNano = r.fixed64().toString()
    else if (f === 9 && w === 2) (s.attributes as Json[]).push(keyValue(r.bytes()))
    else if (f === 11 && w === 2) (s.events as Json[]).push(event(r.bytes()))
    else if (f === 15 && w === 2) s.status = status(r.bytes())
    else r.skip(w)
  }
  return s
}

function scopeSpans(buf: Uint8Array): Json {
  const r = new Reader(buf)
  const ss: Json = { spans: [] }
  for (const [f, w] of r.fields()) {
    if (f === 2 && w === 2) (ss.spans as Json[]).push(span(r.bytes()))
    else r.skip(w)
  }
  return ss
}

function resourceSpans(buf: Uint8Array): Json {
  const r = new Reader(buf)
  const rs: Json = { resource: { attributes: [] }, scopeSpans: [] }
  for (const [f, w] of r.fields()) {
    if (f === 1 && w === 2) (rs.resource as Json).attributes = repeated(r.bytes(), keyValue)
    else if (f === 2 && w === 2) (rs.scopeSpans as Json[]).push(scopeSpans(r.bytes()))
    else r.skip(w)
  }
  return rs
}

export function decodeOtlpProtobuf(buf: Uint8Array): { resourceSpans: Json[] } {
  const r = new Reader(buf)
  const out: Json[] = []
  for (const [f, w] of r.fields()) {
    if (f === 1 && w === 2) out.push(resourceSpans(r.bytes()))
    else r.skip(w)
  }
  return { resourceSpans: out }
}
