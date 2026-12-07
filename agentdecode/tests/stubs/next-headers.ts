/** Test stand-in for next/headers: a cookie jar and request headers the test controls. */
type TestRequest = { jar: Map<string, string>; ip: string; userAgent: string }
// Kept on globalThis: the test file and app code may load this module under different ids.
const g = globalThis as unknown as { __testRequest?: TestRequest }
export const testRequest: TestRequest = (g.__testRequest ??= { jar: new Map(), ip: '10.0.0.1', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130' })

export async function cookies() {
  const { jar } = testRequest
  return {
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string | { name: string }) => void jar.delete(typeof name === 'string' ? name : name.name),
  }
}

export async function headers() {
  return new Headers({ 'user-agent': testRequest.userAgent, 'x-forwarded-for': testRequest.ip })
}
