/** Test stand-in for next/navigation: redirect() and notFound() throw recognizable errors. */
export class Redirect extends Error {
  constructor(public to: string) {
    super(`redirect:${to}`)
  }
}
export class NotFound extends Error {}
export function redirect(to: string): never {
  throw new Redirect(to)
}
export function notFound(): never {
  throw new NotFound('not found')
}
export function useRouter() {
  return { refresh() {}, push() {} }
}
