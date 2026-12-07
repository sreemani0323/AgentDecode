/** Structured JSON logs in production, readable lines in development. */
type Level = 'debug' | 'info' | 'warn' | 'error'
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const min = ORDER[(process.env.LOG_LEVEL as Level) ?? 'info'] ?? 20
const json = process.env.NODE_ENV === 'production'

function emit(level: Level, event: string, fields: Record<string, unknown> = {}) {
  if (ORDER[level] < min || process.env.VITEST) return
  const line = json
    ? JSON.stringify({ level, event, time: new Date().toISOString(), ...fields })
    : `[${level}] ${event} ${Object.keys(fields).length ? JSON.stringify(fields) : ''}`
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}

export const log = {
  debug: (e: string, f?: Record<string, unknown>) => emit('debug', e, f),
  info: (e: string, f?: Record<string, unknown>) => emit('info', e, f),
  warn: (e: string, f?: Record<string, unknown>) => emit('warn', e, f),
  error: (e: string, f?: Record<string, unknown>) => emit('error', e, f),
}
