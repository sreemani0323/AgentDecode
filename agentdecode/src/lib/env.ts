import 'server-only'

/** Central, typed access to configuration. Every optional integration degrades gracefully. */
export const env = {
  get appUrl() {
    return (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/$/, '')
  },
  get isProd() {
    return process.env.NODE_ENV === 'production'
  },
  get signupsEnabled() {
    return process.env.DISABLE_SIGNUPS !== 'true'
  },
  /**
   * Email-and-password sign-in. Passwords need email (to reset them and confirm addresses), so by
   * default they're on only when email is set up, or when no Google/GitHub sign-in is configured
   * (otherwise nobody could sign in). PASSWORD_LOGIN=true|false overrides.
   */
  get passwordAuth() {
    const v = process.env.PASSWORD_LOGIN
    if (v === 'true') return true
    if (v === 'false') return false
    const oauth = !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) || !!(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET)
    return !!process.env.RESEND_API_KEY || !oauth
  },
  get cronSecret() {
    return process.env.CRON_SECRET ?? ''
  },
  /** Run the background worker loop inside the web server process (default on, except on Vercel). */
  get inProcessWorker() {
    if (process.env.IN_PROCESS_WORKER) return process.env.IN_PROCESS_WORKER === 'true'
    return !process.env.VERCEL
  },
  ai: {
    get provider(): 'anthropic' | 'openai' | null {
      const p = process.env.AI_PROVIDER?.toLowerCase()
      if (p === 'anthropic' || p === 'openai') return p
      if (process.env.ANTHROPIC_API_KEY) return 'anthropic'
      if (process.env.OPENAI_API_KEY) return 'openai'
      return null
    },
    get model() {
      if (process.env.AI_MODEL) return process.env.AI_MODEL
      return this.provider === 'anthropic' ? 'claude-haiku-5-5' : 'gpt-4o-mini'
    },
    get anthropicKey() {
      return process.env.ANTHROPIC_API_KEY ?? ''
    },
    get openaiKey() {
      return process.env.OPENAI_API_KEY ?? ''
    },
    /** Any OpenAI-compatible endpoint: OpenAI, Groq, OpenRouter, Together, Ollama… */
    get openaiBaseUrl() {
      return (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '')
    },
  },
  github: {
    get clientId() {
      return process.env.GITHUB_CLIENT_ID ?? ''
    },
    get clientSecret() {
      return process.env.GITHUB_CLIENT_SECRET ?? ''
    },
    get enabled() {
      return !!(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET)
    },
  },
  google: {
    get clientId() {
      return process.env.GOOGLE_CLIENT_ID ?? ''
    },
    get clientSecret() {
      return process.env.GOOGLE_CLIENT_SECRET ?? ''
    },
    get enabled() {
      return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET)
    },
  },
  email: {
    get resendKey() {
      return process.env.RESEND_API_KEY ?? ''
    },
    get from() {
      return process.env.EMAIL_FROM || 'AgentDecode <alerts@agentdecode.dev>'
    },
  },
}
