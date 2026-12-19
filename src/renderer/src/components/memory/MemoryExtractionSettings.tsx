import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AppSettingsV1 } from '@shared/app-settings'
import { getKunRuntimeSettings } from '@shared/app-settings-kun-defaults'
import { MemoryExtractionTargetSchema, type MemoryExtractionSettings as Selection,
  type MemoryExtractionTarget as Target } from '../../../../../kun/src/contracts/agent-memory-extraction'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { emitRendererSettingsChanged, SETTINGS_CHANGED_EVENT } from '../../lib/keyboard-shortcut-settings'
import { useChatStore } from '../../store/chat-store'
import { FloatingComposerModelPicker } from '../chat/FloatingComposerModelPicker'
import { reasoningLabelKey } from '../chat/floating-composer-model-picker-logic'
import { memoryPreviewRow, memoryAgentGroups, useMemoryCatalog, pickMemoryTarget, sameMemoryRoute, targetEngine, targetGroup, useMemoryCatalogs } from './memory-extraction-catalog'

type Destination = 'providers' | 'harnesses'
const manage = (page: Destination) => useChatStore.getState().openSettings(page === 'providers' ? page : 'agentsHarnesses')
const link = 'rounded-md px-2 py-1 text-xs font-medium text-accent hover:bg-accent-soft disabled:opacity-50'

function ExtractionTargetPicker({ value, onChange, source, navigate }: {
  value?: Target; onChange: (value: Target) => void; source: ReturnType<typeof useMemoryCatalogs>
  navigate: (page: Destination) => void
}) {
  const { t } = useTranslation('common')
  const { rows, providers, loading, reload } = source
  const engine = targetEngine(value)
  const provider = value && targetGroup(value)
  const catalog = useMemoryCatalog(source, engine)
  const selected = catalog.groups.find(group => group.providerId === provider && value && group.modelIds.includes(value.model))
  const info = value && selected?.modelInfo?.[value.model]
  const profile = value && selected?.modelProfiles?.[value.model]
  const efforts = info?.reasoningEfforts ?? profile?.reasoning?.supportedEfforts ?? []
  const supported = !value || (selected && (!value.reasoningEffort || efforts.includes(value.reasoningEffort)) &&
    (!value.serviceTier || (info?.serviceTiers?.map(tier => tier.id === 'fast' ? 'priority' : tier.id) ?? profile?.serviceTiers ?? []).includes(value.serviceTier)))
  const change = (update: object) => {
    if (!selected) return
    const next = MemoryExtractionTargetSchema.safeParse({ ...value, ...update })
    if (next.success) onChange(next.data)
  }
  const pick = (id: string, groups: typeof catalog.groups, model: string, group?: string) => {
    const target = pickMemoryTarget(groups, id, model, group)
    if (!target) return false
    // Never carry a depth or speed across accounts, including identical model names.
    if (id !== engine || !sameMemoryRoute(target, value) || !supported) onChange(target)
    return true
  }
  return <div className="flex min-w-0 flex-wrap items-center gap-1">
    <FloatingComposerModelPicker compact mode="select" stretch reasoningScope="memory" canChangeModel
      composerModel={value?.model ?? ''} composerProviderId={provider} composerPickList={[]}
      composerModelGroups={catalog.groups} showProviderInModelLabel agentHarnessId={engine}
      emptyModelState={catalog.loading ? 'loading' : value ? 'unavailable' : undefined}
      composerReasoningEffort={value?.reasoningEffort} composerSpeedTier={value?.serviceTier ?? 'standard'}
      allowedReasoningEfforts={value?.kind !== 'harness' ? ['auto', 'off', 'low', 'medium', 'high', 'xhigh', 'max']
        : ['auto', 'low', 'medium', 'high', 'xhigh', 'max']}
      onComposerModelChange={(model, group) => pick(engine, catalog.groups, model, group)}
      onComposerReasoningEffortChange={selected ? effort => change({ reasoningEffort: effort === 'auto' ? undefined : effort }) : undefined}
      onComposerSpeedTierChange={selected && (value?.kind === 'provider' || info?.serviceTiers?.length) ? tier => change({ serviceTier: tier === 'standard' ? undefined : tier }) : undefined}
      onConfigureProviders={() => navigate('providers')}
      agentRail={{ kunModelGroups: providers.groups, surface: 'code', disabled: false, onPickPreview: pick,
        previewRow: memoryPreviewRow, previewCatalog: (row, groups) => memoryAgentGroups(row, groups, providers.groups), controls: {
        rows, loading, harnessId: engine, credentialMode: value?.kind === 'harness' ? 'native-login' : 'provider',
        providerId: value?.kind === 'provider' ? value.providerId : value?.accountId, harnessLabel: rows.find(row => row.definition.id === engine)?.definition.displayName ?? engine,
        onOpen: () => undefined, onManage: () => navigate('harnesses'), onSelect: () => undefined, needsConfirm: () => false
      } }}
      renderFooter={close => <div className="flex justify-between px-2 pt-1">
        <button type="button" className={link} onClick={reload}>{t('agentUpdate.refreshModels')}</button>
        <button type="button" className={link} onClick={() => { close(); navigate('providers') }}>{t('composerConfigureProviders')}</button>
      </div>} />
    {!loading && !catalog.loading && !supported && <p role="status" className="text-xs text-amber-600">
      {value?.model} · {t('memoryExtractionUnavailable')}
    </p>}
  </div>
}

function ModelControls({ value, onChange, navigate }: {
  value?: Extract<Selection, { mode: 'custom' }>; onChange: (value: Selection) => void
  navigate: (page: Destination) => void
}) {
  const { t } = useTranslation('common')
  const source = useMemoryCatalogs()
  const [adding, setAdding] = useState(false)
  const [duplicate, setDuplicate] = useState(false)
  return <>
    <p className="text-xs leading-5 text-ds-muted">{t('memoryExtractionPrivacy')}</p>
    <ExtractionTargetPicker source={source} value={value?.primary} navigate={navigate} onChange={primary => {
      setDuplicate(false)
      const fallback = sameMemoryRoute(primary, value?.fallback) ? undefined : value?.fallback
      onChange({ mode: 'custom', primary, fallback })
    }} />
    {value && <div className="flex flex-wrap items-center gap-2">
      <label className="flex cursor-pointer items-center gap-2 text-xs">
        <input type="checkbox" checked={Boolean(value.fallback || adding)} onChange={event => {
          setAdding(event.target.checked); setDuplicate(false)
          if (!event.target.checked) onChange({ mode: 'custom', primary: value.primary })
        }} />{t('memoryExtractionFallback')}
      </label>
      {(value.fallback || adding) && <ExtractionTargetPicker source={source} value={value.fallback} navigate={navigate}
        onChange={fallback => {
          if (sameMemoryRoute(value.primary, fallback)) { setDuplicate(true); return }
          setDuplicate(false); setAdding(false); onChange({ ...value, fallback })
        }} />}
      {duplicate && <span role="status" className="text-xs text-amber-600">{t('memoryExtractionDifferent')}</span>}
    </div>}
  </>
}

/** Settings uses its existing draft/autosave. The room editor stages the whole route until Save. */
export function MemoryExtractionSettings({ value, onChange, navigate = manage }: {
  value: Selection; onChange: (value: Selection) => void; navigate?: (page: Destination) => void
}) {
  const { t } = useTranslation('common')
  const [choosing, setChoosing] = useState(false)
  const manual = value.mode === 'custom' || choosing
  return <section className="space-y-2 text-ds-ink" aria-label={t('memoryExtractionTitle')}>
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-auto text-[13px] font-medium">{t('memoryExtractionTitle')}</span>
      <div className="flex gap-1 rounded-lg bg-ds-hover p-1">
        {(['auto', 'custom'] as const).map(mode => <button key={mode} type="button" aria-pressed={manual === (mode === 'custom')}
          className="rounded-md px-2 py-1 text-xs text-ds-muted aria-pressed:bg-ds-panel aria-pressed:text-ds-ink aria-pressed:shadow-sm"
          onClick={() => { setChoosing(mode === 'custom'); if (mode === 'auto') onChange({ mode }) }}>
          {t(mode === 'auto' ? 'autoLabel' : 'memoryExtractionChoose')}
        </button>)}
      </div>
    </div>
    {manual ? <ModelControls value={value.mode === 'custom' ? value : undefined} onChange={next => { setChoosing(false); onChange(next) }} navigate={navigate} />
      : <p className="text-xs leading-5 text-ds-muted">{t('memoryExtractionAuto')}</p>}
  </section>
}

export function MemoryExtractionQuickSettings({ editing, setEditing }: { editing: boolean; setEditing: (editing: boolean) => void }) {
  const { t } = useTranslation('common')
  const [saved, setSaved] = useState<Selection>()
  const [draft, setDraft] = useState<Selection>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.kunGui?.getSettings) return
    let current = true, received = false
    const changed = (event: Event) => {
      received = true
      setSaved(getKunRuntimeSettings((event as CustomEvent<AppSettingsV1>).detail).memoryExtraction)
    }
    window.addEventListener(SETTINGS_CHANGED_EVENT, changed)
    void rendererRuntimeClient.getSettings().then(settings => {
      if (current && !received) setSaved(getKunRuntimeSettings(settings).memoryExtraction)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false; window.removeEventListener(SETTINGS_CHANGED_EVENT, changed) }
  }, [])
  const save = async () => {
    if (!draft || lock.current) return
    lock.current = true; setBusy(true); setFailed(false)
    try {
      const settings = await rendererRuntimeClient.setSettings({ agents: { kun: { memoryExtraction: draft } } })
      setSaved(getKunRuntimeSettings(settings).memoryExtraction)
      emitRendererSettingsChanged(settings)
      setDraft(undefined); setEditing(false)
    } catch { setFailed(true) } finally { lock.current = false; setBusy(false) }
  }
  if (!saved) return failed ? <button type="button" className={link} onClick={() => useChatStore.getState().openSettings('memory')}>{t('memoryExtractionTitle')}</button> : null
  const target = saved.mode === 'custom' && saved.primary
  return <div className="shrink-0 border-b border-ds-border-muted px-3 py-2" data-memory-extraction>
    {editing ? <fieldset disabled={busy} className="min-w-0">
      <MemoryExtractionSettings value={draft ?? saved} onChange={setDraft} />
      {failed && <p role="alert" className="text-xs text-red-500">{t('memoryExtractionSaveFailed')}</p>}
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" className={link} onClick={() => { setEditing(false); setDraft(undefined); setFailed(false) }}>{t('cancel')}</button>
        <button type="button" className={link} disabled={!draft || busy} onClick={() => void save()}>{t('agentsSave')}</button>
      </div>
    </fieldset> : <button type="button" className="flex w-full items-center gap-2 text-xs hover:text-accent" onClick={() => setEditing(true)}>
      <span className="shrink-0 text-ds-muted">{t('memoryExtractionTitle')}</span>
      <span className="ml-auto truncate font-medium">{target ? [targetEngine(target), target.model,
        target.reasoningEffort && t(reasoningLabelKey(target.reasoningEffort))].filter(Boolean).join(' · ') : t('autoLabel')}</span>
      <ChevronDown size={14} />
    </button>}
  </div>
}
