import 'server-only'
import { cookies } from 'next/headers'
import { isTheme, THEME_COOKIE, type Theme } from './theme-values'

/** The visitor's saved theme. Light unless they chose otherwise. */
export async function getTheme(): Promise<Theme> {
  const v = (await cookies()).get(THEME_COOKIE)?.value
  return isTheme(v) ? v : 'light'
}
