import { sql } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { dbDriver, getDb } from '@/db'

export const dynamic = 'force-dynamic'

export async function GET() {
  const started = Date.now()
  try {
    const db = await getDb()
    await db.execute(sql`select 1`)
    const res = await db.execute<{ pending: number; dead: number }>(sql`
      select count(*) filter (where attempts < max_attempts)::int as pending,
             count(*) filter (where attempts >= max_attempts)::int as dead from jobs`)
    return NextResponse.json({
      status: 'ok',
      database: { driver: dbDriver(), latencyMs: Date.now() - started },
      jobs: res.rows[0],
    })
  } catch (err) {
    return NextResponse.json({ status: 'error', error: err instanceof Error ? err.message : 'database unavailable' }, { status: 503 })
  }
}
