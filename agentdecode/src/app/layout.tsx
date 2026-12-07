import type { Metadata, Viewport } from 'next'
import { Atkinson_Hyperlegible_Mono, Atkinson_Hyperlegible_Next } from 'next/font/google'
import { ToastProvider } from '@/components/client'
import { getTheme } from '@/lib/theme'
import './globals.css'

// Atkinson Hyperlegible: glyphs people confuse (I l 1, O 0) are drawn differently. Our users read IDs,
// keys and error text under pressure, so legibility is the requirement. See DESIGN.md.
const sans = Atkinson_Hyperlegible_Next({ subsets: ['latin'], variable: '--font-sans', display: 'swap' })
const mono = Atkinson_Hyperlegible_Mono({ subsets: ['latin'], variable: '--font-mono', display: 'swap' })

export const metadata: Metadata = {
  title: { default: 'AgentDecode: find out why your AI agent failed', template: '%s · AgentDecode' },
  description:
    'Tracing and failure detection for AI agents. AgentDecode catches loops, silent failures, truncations and cost spikes, groups them into issues, and explains the root cause.',
  metadataBase: new URL(process.env.APP_URL ?? 'http://localhost:3000'),
  openGraph: { title: 'AgentDecode', description: 'Find out why your AI agent failed.', type: 'website' },
}

export async function generateViewport(): Promise<Viewport> {
  const theme = await getTheme()
  if (theme === 'dark') return { themeColor: '#121418' }
  if (theme === 'light') return { themeColor: '#f4f5f7' }
  return {
    themeColor: [
      { media: '(prefers-color-scheme: light)', color: '#f4f5f7' },
      { media: '(prefers-color-scheme: dark)', color: '#121418' },
    ],
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = await getTheme()
  return (
    <html lang="en" data-theme={theme} className={`${sans.variable} ${mono.variable}`}>
      <body className="font-sans min-h-dvh">
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  )
}
