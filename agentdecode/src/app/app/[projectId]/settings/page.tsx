import { ActionButton, CopyButton } from '@/components/client'
import { CreateKeyForm, SnippetTabs } from '@/components/connect'
import { PageHeader } from '@/components/ui'
import { aiEnabled } from '@/lib/ai'
import { requireProject } from '@/lib/auth'
import { DEFAULTS } from '@/lib/detectors'
import { env } from '@/lib/env'
import { fmtRelative } from '@/lib/format'
import { listKeys } from '@/lib/queries'
import { loadSampleData, revokeApiKey } from '../../actions'
import { DeleteProjectForm, ProjectSettingsForm } from './forms'

export const metadata = { title: 'Settings' }

export default async function SettingsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const { project, role } = await requireProject(projectId)
  const keys = await listKeys(projectId)
  const canAdmin = role !== 'member'

  return (
    <>
      <PageHeader title="Settings" description={project.name} />
      <div className="space-y-6 max-w-3xl">
        <section className="panel p-5" aria-labelledby="keys-h">
          <h2 id="keys-h" className="font-medium">API keys</h2>
          <p className="text-sm text-muted mt-1 mb-4">Keys let your agent send traces to this project. Revoked keys stop working within 30 seconds.</p>
          {keys.length > 0 && (
            <div className="overflow-x-auto mb-4 rounded border border-line">
              <table className="table-base">
                <thead><tr><th>Name</th><th>Key</th><th>Last used</th><th /></tr></thead>
                <tbody>
                  {keys.map((k) => (
                    <tr key={k.id} className={k.revokedAt ? 'text-faint' : undefined}>
                      <td>{k.name}</td>
                      <td className="font-mono text-xs">{k.prefix}…</td>
                      <td className="text-xs">{k.revokedAt ? `Revoked ${fmtRelative(k.revokedAt)}` : k.lastUsedAt ? fmtRelative(k.lastUsedAt) : 'Never'}</td>
                      <td className="text-right">
                        {!k.revokedAt && (
                          <ActionButton action={revokeApiKey.bind(null, projectId, k.id)} className="btn-ghost text-err h-7" confirm={`Revoke "${k.name}"? Agents using it will stop sending traces.`} showResult={false}>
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
          <h2 id="connect-h" className="font-medium">Send traces</h2>
          <div className="mt-2 mb-4 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted">Endpoint</span>
            <code className="font-mono text-xs rounded border border-line bg-sunk px-2 py-1">{env.appUrl}</code>
            <CopyButton value={env.appUrl} className="btn-ghost h-7 px-2 text-xs" />
          </div>
          <SnippetTabs appUrl={env.appUrl} apiKey="adk_your_api_key" />
        </section>

        <section className="panel p-5" aria-labelledby="detect-h">
          <h2 id="detect-h" className="font-medium">Project and detection</h2>
          <p className="text-sm text-muted mt-1 mb-4">Tune when a run counts as a problem. Changes apply to runs analyzed from now on.</p>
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

        <section className="panel p-5" aria-labelledby="sample-h">
          <h2 id="sample-h" className="font-medium">Sample data</h2>
          <p className="text-sm text-muted mt-1 mb-3">Add 160 runs of a sample support agent to try features. They&apos;re tagged <code className="font-mono text-xs">demo</code>.</p>
          <ActionButton action={loadSampleData.bind(null, projectId)} pendingText="Loading…">Load sample data</ActionButton>
        </section>

        {canAdmin && (
          <section className="rounded-lg border border-err/30 p-5" aria-labelledby="danger-h">
            <h2 id="danger-h" className="font-medium text-err">Delete project</h2>
            <p className="text-sm text-muted mt-1 mb-3">Deletes every trace, issue, alert and API key in this project. This can&apos;t be undone.</p>
            <DeleteProjectForm projectId={projectId} name={project.name} />
          </section>
        )}
      </div>
    </>
  )
}
