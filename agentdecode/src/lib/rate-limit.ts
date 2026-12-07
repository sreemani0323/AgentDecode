/**
 * In-memory token bucket. Per-instance (good enough to blunt abuse and bursts; put a
 * shared limiter such as Upstash/Redis in front if you run many instances).
 */
type Bucket = { tokens: number; updated: number }

export class RateLimiter {
  private buckets = new Map<string, Bucket>()
  constructor(
    private capacity: number,
    private refillPerSec: number,
  ) {}

  take(key: string, cost = 1): { ok: boolean; retryAfterSec: number } {
    const now = Date.now()
    const b = this.buckets.get(key) ?? { tokens: this.capacity, updated: now }
    b.tokens = Math.min(this.capacity, b.tokens + ((now - b.updated) / 1000) * this.refillPerSec)
    b.updated = now
    if (b.tokens >= cost) {
      b.tokens -= cost
      this.buckets.set(key, b)
      this.gc(now)
      return { ok: true, retryAfterSec: 0 }
    }
    this.buckets.set(key, b)
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((cost - b.tokens) / this.refillPerSec)) }
  }

  private gc(now: number) {
    if (this.buckets.size < 10_000) return
    for (const [k, b] of this.buckets) if (now - b.updated > 600_000) this.buckets.delete(k)
  }
}

const g = globalThis as unknown as { __adLimiters?: Record<string, RateLimiter> }
g.__adLimiters ??= {}

export function limiter(name: string, capacity: number, refillPerSec: number) {
  return (g.__adLimiters![name] ??= new RateLimiter(capacity, refillPerSec))
}
