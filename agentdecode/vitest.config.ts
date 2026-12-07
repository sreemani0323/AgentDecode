import { defineConfig } from 'vitest/config'
import path from 'node:path'

const r = (p: string) => path.resolve(import.meta.dirname, p)

export default defineConfig({
  resolve: {
    alias: {
      '@': r('src'),
      'server-only': r('tests/server-only-stub.ts'),
      // Request-scoped Next.js APIs, replaced so server actions can run in tests.
      'next/headers': r('tests/stubs/next-headers.ts'),
      'next/navigation': r('tests/stubs/next-navigation.ts'),
      'next/cache': r('tests/stubs/next-cache.ts'),
    },
  },
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 30000, fileParallelism: false },
})
