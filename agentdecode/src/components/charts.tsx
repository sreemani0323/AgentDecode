import { fmtCost, fmtDuration } from '@/lib/format'

type Point = { bucket: string; ok: number; errors: number; flagged: number; cost: number; p95: number | null }

function label(bucket: string, unit: 'hour' | 'day') {
  const d = new Date(bucket)
  return unit === 'hour'
    ? d.toLocaleTimeString('en-US', { hour: 'numeric', hour12: true })
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/**
 * Stacked bars per bucket. Healthy runs are neutral gray; problems are orange (solid = failed,
 * lighter = flagged). Only problems draw the eye. Server-rendered SVG, no JS.
 */
export function RunsChart({ data, unit }: { data: Point[]; unit: 'hour' | 'day' }) {
  const W = 720
  const H = 180
  const pad = { l: 32, r: 8, t: 8, b: 22 }
  const max = Math.max(1, ...data.map((d) => d.ok + d.errors + d.flagged))
  const niceMax = niceCeil(max)
  const bw = (W - pad.l - pad.r) / Math.max(1, data.length)
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / niceMax)
  const step = Math.ceil(data.length / 8)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Runs over time, split by outcome">
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line x1={pad.l} x2={W - pad.r} y1={y(niceMax * f)} y2={y(niceMax * f)} className="stroke-line" strokeDasharray={f === 0 ? undefined : '2 3'} />
          <text x={pad.l - 6} y={y(niceMax * f) + 3} textAnchor="end" className="fill-faint text-[11px]">
            {Math.round(niceMax * f)}
          </text>
        </g>
      ))}
      {data.map((d, i) => {
        const x = pad.l + i * bw + bw * 0.15
        const w = Math.max(1, bw * 0.7)
        let acc = 0
        const seg = (v: number, cls: string) => {
          if (!v) return null
          const r = <rect key={cls} x={x} y={y(acc + v)} width={w} height={y(acc) - y(acc + v)} className={cls} rx={1} />
          acc += v
          return r
        }
        return (
          <g key={d.bucket}>
            <title>{`${label(d.bucket, unit)}: ${d.ok} healthy, ${d.flagged} flagged, ${d.errors} failed`}</title>
            {seg(d.ok, 'fill-bar/35')}
            {seg(d.flagged, 'fill-signal/50')}
            {seg(d.errors, 'fill-signal')}
            <rect x={pad.l + i * bw} y={pad.t} width={bw} height={H - pad.t - pad.b} fill="transparent" />
            {i % step === 0 && (
              <text x={x + w / 2} y={H - 6} textAnchor="middle" className="fill-faint text-[11px]">
                {label(d.bucket, unit)}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

/** Compact line chart for a single metric. */
export function LineChart({ data, unit, metric }: { data: Point[]; unit: 'hour' | 'day'; metric: 'cost' | 'p95' }) {
  const W = 340
  const H = 120
  const pad = { l: 8, r: 8, t: 10, b: 18 }
  const vals = data.map((d) => (metric === 'cost' ? d.cost : d.p95))
  const max = Math.max(...vals.map((v) => v ?? 0), metric === 'cost' ? 0.01 : 1)
  const x = (i: number) => pad.l + (i / Math.max(1, data.length - 1)) * (W - pad.l - pad.r)
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max)
  let path = ''
  vals.forEach((v, i) => {
    if (v == null) return
    path += `${path ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`
  })
  const fmt = metric === 'cost' ? fmtCost : fmtDuration
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label={metric === 'cost' ? 'Spend over time' : 'p95 run time over time'}>
      <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} className="stroke-line" />
      <text x={W - pad.r} y={pad.t - 2} textAnchor="end" className="fill-faint text-[11px]">
        peak {fmt(max)}
      </text>
      {path && <path d={path} fill="none" className="stroke-ink" strokeWidth={1.5} strokeLinejoin="round" />}
      {data.length > 0 && (
        <>
          <text x={pad.l} y={H - 4} className="fill-faint text-[11px]">
            {label(data[0].bucket, unit)}
          </text>
          <text x={W - pad.r} y={H - 4} textAnchor="end" className="fill-faint text-[11px]">
            {label(data[data.length - 1].bucket, unit)}
          </text>
        </>
      )}
    </svg>
  )
}

export function Sparkline({ values, className }: { values: number[]; className?: string }) {
  const max = Math.max(1, ...values)
  const w = 3
  const gap = 1.5
  return (
    <svg viewBox={`0 0 ${values.length * (w + gap)} 20`} className={className ?? 'h-5 w-[63px]'} aria-hidden="true">
      {values.map((v, i) => (
        <rect key={i} x={i * (w + gap)} y={20 - Math.max(v ? 2 : 1, (v / max) * 20)} width={w} height={Math.max(v ? 2 : 1, (v / max) * 20)} className={v ? 'fill-signal/80' : 'fill-line'} rx={0.5} />
      ))}
    </svg>
  )
}

function niceCeil(n: number) {
  if (n <= 5) return 5
  const p = 10 ** Math.floor(Math.log10(n))
  const m = n / p
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p
}
