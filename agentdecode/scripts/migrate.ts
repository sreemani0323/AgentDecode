/**
 * Apply database migrations and exit. The app also migrates on boot; run this in CI/CD
 * (e.g. a release step) when you want migrations to happen before new code serves traffic.
 *
 *   DATABASE_URL=postgres://… npm run db:migrate
 */
import { closeDb, dbDriver, getDb } from '@/db'

await getDb()
console.log(`Migrations applied (${dbDriver()}).`)
await closeDb()
