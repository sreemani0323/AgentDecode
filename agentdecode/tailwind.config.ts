import type { Config } from 'tailwindcss'

// Colors map to CSS variables in globals.css; DESIGN.md explains what each one is for.
const v = (name: string) => `rgb(var(--${name}) / <alpha-value>)`

export default {
  content: ['./src/**/*.{ts,tsx}'],
  darkMode: ['variant', ['@media (prefers-color-scheme: dark) { &:not([data-theme=light] *) }', '&:is([data-theme=dark] *)']],
  theme: {
    extend: {
      colors: {
        bg: v('bg'),
        panel: v('panel'),
        sunk: v('sunk'),
        ink: v('ink'),
        muted: v('muted'),
        faint: v('faint'),
        line: v('line'),
        'line-strong': v('line-strong'),
        signal: v('signal'),
        'signal-ink': v('signal-ink'),
        danger: v('danger'),
        ok: v('ok'),
        focus: v('focus'),
        bar: v('bar'),
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      fontSize: {
        '2xs': ['0.75rem', { lineHeight: '1rem' }],
      },
      borderRadius: { DEFAULT: '5px', md: '6px', lg: '8px' },
      maxWidth: { measure: '68ch' },
    },
  },
  plugins: [],
} satisfies Config
