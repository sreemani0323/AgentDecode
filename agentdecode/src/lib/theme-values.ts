/** Shared by the server (reads the cookie) and the theme switch (writes it). */
export type Theme = 'light' | 'dark' | 'system'
export const THEME_COOKIE = 'ad_theme'
export const isTheme = (v: unknown): v is Theme => v === 'light' || v === 'dark' || v === 'system'
