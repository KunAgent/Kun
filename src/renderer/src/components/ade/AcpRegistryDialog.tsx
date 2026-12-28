import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, RefreshCw, X } from 'lucide-react'
import { ACP_REGISTRY_INDEX, type RegistryAgent, type RegistryIndex, type RegistryOption } from '@shared/acp-registry'
import type { KunHarnessSettingsV1 } from '@shared/app-settings'
import { AgentCenterCustomForm } from './agent-center-custom-form'
import { fetchRegistry, prepareRegistry, registryStatus, type RegistryDraft } from './acp-registry-client'
import { settingsButtonClass } from '../settings-button'

export function AcpRegistryDialog({ settings, updateKun, onClose, onSaved, settingsSurface }: {
  settings: KunHarnessSettingsV1
  updateKun: (patch: { harnesses?: Partial<KunHarnessSettingsV1> }) => void
  onClose: () => void
  onSaved: (id: string) => void
  settingsSurface: boolean
}): ReactElement {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation('common')
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState<RegistryIndex>()
  const [reload, setReload] = useState(0)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(true)
  const [draft, setDraft] = useState<RegistryDraft>()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    const request = new AbortController()
    pending.current = request
    setBusy(true)
    setFailed(false)
    setIndex(undefined)
    void fetchRegistry(request.signal).then(result => {
      if (!request.signal.aborted) setIndex(result)
    }).catch(() => { if (!request.signal.aborted) setFailed(true) }).finally(() => {
      if (!request.signal.aborted) { setBusy(false); pending.current = null }
    })
    return () => pending.current?.abort()
  }, [reload])

  const prepare = async (agent: RegistryAgent, option: RegistryOption): Promise<void> => {
    if (pending.current || option.unsupported || !['install', 'update'].includes(registryStatus(settings, agent, option))) return
    const request = new AbortController()
    pending.current = request
    setBusy(true)
    setFailed(false)
    const previous = settings.providers[`registry-${agent.id}`]
    try {
      const receipt = await prepareRegistry(agent, option, request.signal)
      if (!request.signal.aborted) setDraft({ receipt, name: previous?.label ?? agent.name, previous })
    } catch {
      if (!request.signal.aborted) setFailed(true)
    } finally {
      if (!request.signal.aborted) { setBusy(false); pending.current = null }
    }
  }
  const search = query.trim().toLowerCase()
  const matches = index?.agents.filter(agent => [agent.id, agent.name, agent.description, agent.repository,
    ...agent.options.map(item => item.source)].some(field => field?.toLowerCase().includes(search)))
  const title = t('adeSettings.acpRegistryP2.title')
  return (
    <div role="dialog" aria-modal="true" aria-label={title} data-acp-registry
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}
      className={`${settingsSurface ? 'ds-settings-surface ' : ''}fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-3 md:p-6`}>
      <section className="flex max-h-[90vh] w-full max-w-[700px] flex-col rounded-2xl border border-ds-border bg-ds-card text-[13px] text-ds-ink shadow-2xl">
        <header className="space-y-3 border-b border-ds-border-muted p-4">
          <div className="flex items-center gap-2">
            {draft && <button type="button" aria-label={tc('agentAdd.back')} className={settingsButtonClass({ size: 'icon' })}
              onClick={() => setDraft(undefined)}><ArrowLeft className="size-4" /></button>}
            <h2 className="min-w-0 flex-1 text-[16px] font-semibold">{title} · {index?.platform}</h2>
            {!draft && <button type="button" disabled={busy} aria-label={tc('agentCenter.refreshAll')}
              className={settingsButtonClass({ size: 'icon' })} onClick={() => setReload(value => value + 1)}>
              <RefreshCw className={`size-4 ${busy ? 'animate-spin' : ''}`} /></button>}
            <button type="button" className={settingsButtonClass({ size: 'icon' })} aria-label={tc('agentAdd.cancel')} onClick={onClose}><X className="size-4" /></button>
          </div>
          <p className="break-all text-xs text-ds-muted">{ACP_REGISTRY_INDEX}</p>
          {!draft && <>
            <p className="text-xs text-ds-muted">{t('adeSettings.acpRegistryP2.hint')}</p>
            <input autoFocus type="search" value={query} aria-label={t('adeSettings.acpRegistryP2.search')} placeholder={t('adeSettings.acpRegistryP2.search')}
              onChange={event => setQuery(event.target.value)} className="h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3" />
          </>}
          {busy && <p role="status">{tc('agentIntegrations.loadingCatalog')}</p>}
          {failed && <p role="alert" className="text-ds-status-danger">{t('adeSettings.acpRegistryP2.failed')}</p>}
        </header>
        <div className="min-h-0 space-y-3 overflow-y-auto p-4" key={draft?.receipt.id ?? 'list'}>
          {draft ? <>
            <p className="break-all font-mono text-xs">{draft.receipt.kind} · {draft.receipt.version} · {draft.receipt.source}</p>
            {draft.receipt.sha256 && <p className="break-all font-mono text-xs">SHA-256: {draft.receipt.sha256}</p>}
            <AgentCenterCustomForm mode="acp" settings={settings} updateKun={updateKun} registry={draft} t={t} tCommon={tc} onSaved={onSaved} />
          </> : matches?.map(agent => {
            const installed = settings.providers[`registry-${agent.id}`]?.acpRegistry
            return <article key={agent.id} className="space-y-2 break-words rounded-xl border border-ds-border-muted p-3">
              <h3 className="font-semibold">{agent.name} · {agent.id} · {agent.version}</h3>
              <p className="text-ds-muted">{agent.description}</p>
              <div className="break-all text-xs text-ds-muted">{agent.repository}<div>{agent.licenseUrl}</div></div>
              {!!agent.targets.length && <p className="text-xs text-ds-muted">{agent.targets.join(' · ')}</p>}
              {installed && <p className="break-all text-xs text-accent">{t('adeSettings.acpRegistryP2.installed')} {installed.version} · {installed.source}</p>}
              {agent.options.map(option => {
                const status = registryStatus(settings, agent, option)
                return <div key={option.kind} className="flex flex-wrap items-center gap-2 border-t border-ds-border-muted pt-2">
                  <div className="min-w-0 flex-1 basis-64 break-all font-mono text-xs">
                    <strong>{option.kind}</strong> · {option.source}
                    {option.sha256 && <div>SHA-256: {option.sha256}</div>}
                    {!option.unsupported && <div className="text-ds-muted">{[option.command, ...option.args].join(' ')}</div>}
                  </div>
                  {option.unsupported ? <span className="text-xs text-ds-muted">{t(`adeSettings.acpRegistryP2.${option.unsupported}`)}</span>
                    : status === 'install' || status === 'update' ? <button type="button" disabled={busy} className={settingsButtonClass({})}
                      onClick={() => void prepare(agent, option)}>{t(`adeSettings.acpRegistryP2.${status}`)}</button>
                      : <span className="text-xs text-ds-muted">{t(`adeSettings.acpRegistryP2.${status}`)}</span>}
                </div>
              })}
            </article>
          })}
          {!busy && matches?.length === 0 && <p>{tc('agentIntegrations.noMatches')}</p>}
        </div>
      </section>
    </div>
  )
}
