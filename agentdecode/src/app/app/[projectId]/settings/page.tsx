import { ActionButton, CopyButton } from '@/components/client'
import { CreateKeyForm, SnippetTabs } from '@/components/connect'
import { ExampleBadge, PageHeader } from '@/components/ui'
import { aiEnabled } from '@/lib/ai'
import { requireProject } from '@/lib/auth'
import { DEFAULTS } from '@/lib/detectors'
import { env } from '@/lib/env'
import { fmtRelative } from '@/lib/format'
import { listKeys } from '@/lib/queries'
import { openExampleProject, revokeApiKey } from '../../actions'
import { DeleteProjectForm, ProjectSettingsForm } from './forms'

export const metadata = { title: 'Setup and settings' }

/*
 * Ordered by how often people need each part: connecting (keys, snippets) first, tuning next,
 * deleting last and set apart. Destructive controls are red and ask first; nothing else is red.
 */
export default async function SettingsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const { project, role } = await requireProject(projectId)
  const keys = await listKeys(projectId)
  const canAdmin = role !== 'member'
  const live = keys.filter((k) => !k.revokedAt)

  return (
    <>
      <PageHeader title="Setup and settings" description={<>Everything for the project <strong className="text-ink">{project.name}</strong>. {project.isExample && <ExampleBadge />}</>} />
      <div className="space-y-6 max-w-3xl">
        <section className="panel p-5" aria-labelledby="keys-h">
          <h2 id="keys-h" className="text-[17px] font-bold">API keys</h2>
          <p className="text-muted mt-1 mb-4 max-w-measure">
            A key lets your agent send runs to this project and nothing else: it can&rsquo;t read data or reach other projects. We store only a hash, so a key is shown once when you create it. Revoked keys stop working within 30 seconds.
          </p>
          {keys.length > 0 && (
            <div className="overflow-x-auto mb-5 rounded-md border border-line">
              <table className="table-base">
                <thead><tr><th>Name</th><th>Starts with</th><th>Last used</th><th><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {keys.map((k) => (
                    <tr key={k.id} className={k.revokedAt ? 'text-muted' : undefined}>
                      <td className="font-semibold">{k.name}</td>
                      <td className="font-mono text-[13px]">{k.prefix}</td>
                      <td className="text-[13px]">{k.revokedAt ? `Revoked ${fmtRelative(k.revokedAt)}` : k.lastUsedAt ? fmtRelative(k.lastUsedAt) : 'Not used yet'}</td>
                      <td className="text-right">
                        {!k.revokedAt && (
                          <ActionButton
                            action={revokeApiKey.bind(null, projectId, k.id)}
                            className="btn-danger-quiet btn-sm"
                            pendingText="Revoking…"
                            confirm={{
                              title: `Revoke the key “${k.name}”?`,
                              body: `Anything using it stops sending runs within 30 seconds.${live.length === 1 ? ' It is this project’s only working key.' : ''} This can’t be undone; you can create a new key afterwards.`,
                              action: 'Revoke key',
                            }}
                          >
                            Revoke
                          </ActionButton>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <CreateKeyForm projectId={projectId} />
        </section>

        <section className="panel p-5" aria-labelledby="connect-h">
          <h2 id="connect-h" className="text-[17px] font-bold">Connect your agent</h2>
          <div className="mt-2 mb-4 flex flex-wrap items-center gap-2">
            <span className="text-muted">Server address</span>
            <code className="font-mono text-[13px] rounded border border-line bg-sunk px-2 py-1">{env.appUrl}</code>
            <CopyButton value={env.appUrl} className="btn-ghost btn-sm" />
          </div>
          <SnippetTabs appUrl={env.appUrl} apiKey="adk_your_api_key" />
        </section>

        <section className="panel p-5" aria-labelledby="detect-h">
          <h2 id="detect-h" className="text-[17px] font-bold">What counts as a problem</h2>
          <p className="text-muted mt-1 mb-5 max-w-measure">These rules decide which runs are flagged. Changes apply to runs received from now on; past runs keep the result they got.</p>
          <ProjectSettingsForm
            projectId={projectId}
            canEdit={canAdmin}
            aiReady={aiEnabled()}
            values={{
              name: project.name,
              retentionDays: project.retentionDays,
              autoEval: !!project.settings.autoEval,
              loopThreshold: project.settings.loopThreshold ?? DEFAULTS.loopThreshold,
              costThresholdUsd: project.settings.costThresholdUsd ?? DEFAULTS.costThresholdUsd,
              slowLlmSec: (project.settings.slowLlmMs ?? DEFAULTS.slowLlmMs) / 1000,
              maxSpans: project.settings.maxSpans ?? DEFAULTS.maxSpans,
            }}
          />
        </section>

        {!project.isExample && (
          <section className="panel p-5" aria-labelledby="example-h">
            <h2 id="example-h" className="text-[17px] font-bold">Try it with example data</h2>
            <p className="text-muted mt-1 mb-4 max-w-measure">
              Opens a separate project filled with recorded runs of a sample support agent, including loops and failures. It&rsquo;s labeled as example data everywhere and never mixes with this project.
            </p>
            <ActionButton action={openExampleProject} pendingText="Opening…">Open example project</ActionButton>
          </section>
        )}

        {canAdmin && (
          <section className="rounded-lg border border-danger/40 bg-panel p-5" aria-labelledby="danger-h">
            <h2 id="danger-h" className="text-[17px] font-bold">Delete this project</h2>
            <p className="text-muted mt-1 mb-4 max-w-measure">Deletes every run, issue, alert and API key in {project.name}. Agents using its keys will start getting errors. This can&rsquo;t be undone.</p>
            <DeleteProjectForm projectId={projectId} name={project.name} />
          </section>
        )}
      </div>
    </>
  )
}
