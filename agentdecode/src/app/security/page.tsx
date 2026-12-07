import Link from 'next/link'
import { GITHUB, GITHUB_SRC, SiteFooter, SiteHeader } from '@/components/site'

export const metadata = {
  title: 'Security and data',
  description: 'How AgentDecode stores, protects and deletes your agent data, how sign-in and permissions work, and what it does not do yet.',
}

const src = (path: string) => `${GITHUB_SRC}/${path}`

/*
 * Every statement here describes code in this repository and links to it.
 * If the code changes, this page must change with it.
 */
export default function SecurityPage() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-5 pt-12 grid gap-12 lg:grid-cols-[13rem_minmax(0,1fr)]">
        <nav aria-label="On this page" className="hidden lg:block text-[14px]">
          <div className="sticky top-24 space-y-1.5">
            {[
              ['data', 'Your data'],
              ['accounts', 'Accounts and sign-in'],
              ['access', 'Who can see what'],
              ['ingest', 'API keys and ingest'],
              ['outbound', 'What leaves the server'],
              ['web', 'Web protections'],
              ['gaps', 'What we don’t have yet'],
              ['report', 'Reporting a problem'],
            ].map(([id, label]) => (
              <a key={id} href={`#${id}`} className="block text-muted hover:text-ink">
                {label}
              </a>
            ))}
          </div>
        </nav>
        <article className="prose-doc max-w-measure pb-8">
          <h1 className="text-[40px] leading-tight font-bold">Security and data</h1>
          <p className="text-[18px] text-muted">
            Agent traces often contain your customers&apos; messages, so this page explains exactly how AgentDecode handles them. Each section links to
            the code that does it. AgentDecode is open source, so you can check every claim, or run it on your own servers so the data never leaves
            them.
          </p>

          <h2 id="data">Your data</h2>
          <ul>
            <li><strong>Storage.</strong> Everything lives in one Postgres database: accounts, projects, runs and issues. There is no second datastore or log pipeline holding copies.</li>
            <li><strong>What is recorded</strong> is what your code sends: step names, timings, status, token counts, model names and, unless you turn it off, inputs and outputs. With <code>capture_content=False</code> (Python) or <code>captureContent: false</code> (TypeScript), inputs and outputs never leave your process.</li>
            <li><strong>Size limits.</strong> Inputs and outputs over 64 KB are cut down before storage, and requests are capped at 5 MB and 2,000 steps (<a href={src('src/lib/ingest/types.ts')}>types.ts</a>).</li>
            <li><strong>Retention.</strong> Runs are kept for 30 days by default. Each project can choose 1 to 365 days. A background job deletes expired runs, their steps and scores every hour (<a href={src('src/lib/processing.ts')}>purgeRetention</a>).</li>
            <li><strong>Deletion.</strong> Deleting a project deletes all of its runs, issues, keys and alerts immediately. Deleting your account deletes your sessions and memberships, and every workspace where you are the only member, with everything in it.</li>
          </ul>

          <h2 id="accounts">Accounts and sign-in</h2>
          <ul>
            <li><strong>Passwords</strong> are hashed with scrypt and a random salt per password, and compared in constant time (<a href={src('src/lib/crypto.ts')}>crypto.ts</a>). They must be at least 10 characters, and very common passwords are refused. Password sign-in is turned off on servers that can&apos;t send email (so a password could never be reset); those use Google and GitHub only. Sign-in with Google and GitHub is available when the server has them configured (<a href={src('src/lib/oauth.ts')}>oauth.ts</a>).</li>
            <li><strong>Google and GitHub sign-in</strong> use the OAuth authorization code flow with a random <code>state</code> in an <code>HttpOnly</code> cookie, plus PKCE for Google. Only addresses the provider marks as verified are accepted. Linking to an existing account whose email was never confirmed removes that account&apos;s password and signs out its sessions, which stops someone from registering your address before you do.</li>
            <li><strong>Email confirmation</strong> links are single-use, expire after 24 hours and are stored as hashes (<a href={src('src/lib/email-verification.ts')}>email-verification.ts</a>).</li>
            <li><strong>Sessions.</strong> Signing in creates a random token. The browser keeps it in an <code>HttpOnly</code>, <code>SameSite=Lax</code> cookie (<code>Secure</code> over HTTPS), and the database stores only its SHA-256 hash, so a copy of the database can&apos;t be used to sign in. Sessions last 30 days.</li>
            <li><strong>Signing out</strong> deletes the session on the server, not just the cookie. Your account page lists every signed-in device and can sign out all the others. Changing your password signs out every other session.</li>
            <li><strong>Guessing.</strong> Sign-in allows 10 attempts per 15 minutes per address and email; sign-up and password reset are limited too. A wrong email and a wrong password get the same message.</li>
            <li><strong>Password reset</strong> links are single-use, expire after one hour and are stored as hashes. Asking for a reset doesn&apos;t reveal whether an account exists.</li>
          </ul>

          <h2 id="access">Who can see what</h2>
          <ul>
            <li>Data belongs to a <strong>workspace</strong>. Only its members can see its projects. Every page and every action checks membership on the server before reading or changing anything (<a href={src('src/lib/auth.ts')}>auth.ts</a>). A project you can&apos;t access returns &ldquo;not found&rdquo;, so its existence isn&apos;t revealed.</li>
            <li><strong>Roles.</strong> Owners and admins can invite and remove people and change roles; members can use everything in the workspace&apos;s projects. Only owners can make someone an owner, and a workspace always keeps at least one owner.</li>
            <li>These rules are covered by automated tests that try to cross workspace boundaries (<a href={`${GITHUB}/blob/main/agentdecode/tests/authz.test.ts`}>authz.test.ts</a>).</li>
          </ul>

          <h2 id="ingest">API keys and ingest</h2>
          <ul>
            <li>A key belongs to <strong>one project</strong> and can only <strong>send</strong> data. It can&apos;t read runs, list projects or change settings.</li>
            <li>Keys are shown once when created and stored only as SHA-256 hashes. A revoked key stops working within 30 seconds (<a href={src('src/lib/ingest/http.ts')}>http.ts</a>).</li>
            <li>Each project is rate-limited, so a runaway agent can&apos;t flood the server.</li>
          </ul>

          <h2 id="outbound">What leaves the server</h2>
          <p>By default, nothing. Three optional integrations send data out, and only when the server operator adds their key:</p>
          <table>
            <thead>
              <tr><th>Integration</th><th>What is sent</th><th>When</th></tr>
            </thead>
            <tbody>
              <tr><td>Anthropic or an OpenAI-compatible API</td><td>The steps of one run (inputs, outputs, errors)</td><td>When someone clicks &ldquo;Diagnose&rdquo;, or when the project turns on the quality judge</td></tr>
              <tr><td>Resend (email)</td><td>Recipient address and the alert, invite or reset message</td><td>When an email is sent</td></tr>
              <tr><td>Your webhooks</td><td>The alert message</td><td>When an alert fires</td></tr>
            </tbody>
          </table>
          <p>
            Webhooks must use HTTPS. Before every delivery the address is resolved and refused if it points at a private, loopback or link-local
            network, so an alert can&apos;t be aimed at the server&apos;s internal services (<a href={src('src/lib/notify.ts')}>notify.ts</a>).
          </p>
          <p>The website loads no analytics, advertising or third-party scripts, and fonts are served from the same server. The only cookie is the sign-in session.</p>

          <h2 id="web">Web protections</h2>
          <ul>
            <li>Every response sets <code>Strict-Transport-Security</code>, <code>X-Frame-Options: DENY</code>, <code>X-Content-Type-Options: nosniff</code>, a strict referrer policy and a permissions policy that turns off camera, microphone and location (<a href={src('next.config.ts')}>next.config.ts</a>).</li>
            <li>Every form is a server action. Next.js rejects server actions whose <code>Origin</code> doesn&apos;t match the site, which together with <code>SameSite</code> cookies blocks cross-site request forgery.</li>
            <li>All database access goes through parameterized queries (Drizzle ORM); user input is never concatenated into SQL.</li>
          </ul>

          <h2 id="gaps">What we don&apos;t have yet</h2>
          <ul>
            <li>No SOC 2 or other third-party audit.</li>
            <li>No single sign-on (SAML) and no two-factor authentication yet. If you need them now, sign in with Google or GitHub, which apply your two-factor settings there.</li>
            <li>No encryption of individual fields beyond what your Postgres provider does at rest.</li>
            <li>Rate limits are kept in each server&apos;s memory, so with several servers each one counts separately.</li>
          </ul>

          <h2 id="report">Reporting a problem</h2>
          <p>
            If you find a security issue, please report it privately through{' '}
            <a href={`${GITHUB}/security/advisories/new`}>GitHub security advisories</a> rather than a public issue. You can also check the{' '}
            <Link href="/api/health">service status</Link>, which reports whether the database is reachable and whether background jobs are keeping up.
          </p>
        </article>
      </main>
      <SiteFooter />
    </>
  )
}
