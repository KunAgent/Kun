import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ShieldCheck, X } from 'lucide-react'
import type { KunSubagentProfileV1 } from '@shared/app-settings'
import { readyHarnessProfiles } from '@shared/harness-enablement'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { managedAccountForRoute } from '../../../../../kun/src/contracts/harness-accounts'
import { useAccountModelGroups } from '../../hooks/use-account-model-groups'
import { harnessDefaultsSnapshot } from '../../lib/harness-defaults'
import { harnessCredentialLabelKey } from '../../lib/harness-connection-presentation'
import {
  harnessRowAvailable, harnessRowRunsTurns, loadHarnesses, loadHarnessProviderGroups, useHarnessStore
} from '../../store/harness-store'
import { useDialogFocus } from '../use-dialog-focus'
import { SubagentIcon } from './SubagentIcon'
import { ModelSelect } from './SubagentProfileControls'
import { ProfilePermissions, profileScope, type ProfileScope } from './SubagentProfilePermissions'
import { SubagentRoleTile } from './SubagentRoleTile'
import { SubagentRosterStatus } from './SubagentRosterStatus'
import {
  loadCapabilityCatalog, PRESET_COLORS, resolveReasoningOptions, type CapabilityCatalog
} from './subagent-settings-support'

const fieldClass = 'block w-full min-w-0 rounded-[10px] border border-ds-border bg-[var(--ds-surface-elevated)] px-3 py-2 text-[13px] leading-[18px] text-ds-ink placeholder:text-ds-faint focus:border-accent focus:ring-2 focus:ring-accent-tint/15 disabled:opacity-60'
const columns = 'grid grid-cols-1 gap-3 min-[440px]:grid-cols-2'
const tabs = ['basic', 'permissions'] as const

export function ProfileDialog({
  profile: initial, isNew, builtin, groups, onSave, onCancel
}: {
  profile: KunSubagentProfileV1
  isNew: boolean
  builtin: boolean
  groups: ModelProviderModelGroup[]
  onSave: (p: KunSubagentProfileV1) => void | Promise<void>
  onCancel: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const { t: tSettings } = useTranslation('settings')
  const id = useId()
  const [d, setD] = useState<KunSubagentProfileV1>(() => isNew && !builtin && !initial.color
    ? { ...initial, color: PRESET_COLORS[0] } : initial)
  const [tab, setTab] = useState<typeof tabs[number]>('basic')
  // Custom with no exclusions serializes as inherit, but remains a distinct draft choice.
  const [scope, setScope] = useState<ProfileScope>(() => profileScope(initial))
  const [catalog, setCatalog] = useState<CapabilityCatalog | null>(null)
  const requestedCatalog = useRef(false)
  useEffect(() => {
    if (tab !== 'permissions' || requestedCatalog.current) return
    requestedCatalog.current = true
    void loadCapabilityCatalog().then(setCatalog)
  }, [tab])

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const cancel = (): void => { if (!pending.current) onCancel() }
  const focus = useDialogFocus<HTMLDialogElement>(cancel)
  const dialog = focus.ref
  // Top layer keeps the dialog centered even inside a transformed sidebar or settings sheet.
  useLayoutEffect(() => {
    const node = dialog.current
    if (!node) return
    if (node.isConnected && typeof node.showModal === 'function') node.showModal()
    else node.open = true
    node.querySelector<HTMLElement>('[data-dialog-initial]:enabled')?.focus()
    return () => node.close?.()
  }, [dialog])

  const save = async (): Promise<void> => {
    if (pending.current) return
    pending.current = true
    setSaving(true)
    setError('')
    dialog.current?.focus({ preventScroll: true })
    try {
      // The parent owns dismissal and must only unmount after persistence succeeds.
      await onSave({ ...d, name: d.name.trim() || d.id })
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : ''
      setError([t('subagentProfile.saveFailed', 'Could not save this role. Try again.'), detail].filter(Boolean).join(' '))
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  const harnessRows = useHarnessStore((state) => state.rows)
  const aliasModels = useHarnessStore((state) => d.harnessId ? state.providerGroups[d.harnessId]?.aliasGroups : undefined)
  const harness = harnessRows.find((row) => row.definition.id === d.harnessId)
  const engines = harnessRows.filter((row) => row.definition.id !== 'kun' && harnessRowRunsTurns(row) && harnessRowAvailable(row))
  const aliasProfiles = harness ? readyHarnessProfiles(harness).filter((profile) => profile.gatewayBinding) : []
  const modelGroups = useAccountModelGroups(d, groups)
  const efforts = resolveReasoningOptions(modelGroups, d.model ?? '', d.providerId ?? '')
  const selectRoute = (harnessId: string | undefined, mode?: KunSubagentProfileV1['credentialMode']): void => {
    const row = harnessRows.find((candidate) => candidate.definition.id === harnessId)
    const defaults = harnessId ? harnessDefaultsSnapshot()[harnessId] : undefined
    const available = row ? readyHarnessProfiles(row).filter((p) => !mode || p.credentialMode === mode) : []
    const chosen = available.find((p) => p.credentialMode === defaults?.credentialMode && p.providerId === defaults?.providerId && !p.gatewayBinding) ?? available[0]
    setD((previous) => ({
      ...previous, harnessId, credentialMode: mode ?? chosen?.credentialMode,
      providerId: chosen?.providerId, model: undefined, gatewayBinding: chosen?.gatewayBinding
    }))
  }
  useEffect(() => { if (d.harnessId) void loadHarnessProviderGroups(d.harnessId) }, [d.harnessId])
  useEffect(() => { void loadHarnesses(true, { waitMs: 3_000 }) }, [])

  const set = <K extends keyof KunSubagentProfileV1>(key: K, value: KunSubagentProfileV1[K]): void =>
    setD((profile) => ({ ...profile, [key]: value }))
  const avatar = <SubagentRoleTile profileId={d.id} color={builtin ? undefined : d.color} size={48} />
  const title = isNew ? t('subagentsPanel.newSubagent', 'New subagent') : t('subagentProfile.edit', 'Edit subagent')
  const scopeLabels = {
    readOnly: t('agentsView.permScopeReadOnly', 'Read-only'),
    all: t('agentsView.permScopeAll', 'All'),
    custom: t('agentsView.permScopeCustom', 'Custom')
  }

  return (
    <dialog
      {...focus}
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-busy={saving}
      onCancel={(event) => { event.preventDefault(); cancel() }}
      className="fixed inset-0 m-auto w-[520px] max-h-none max-w-[calc(100vw-24px)] overflow-hidden rounded-[22px] border border-ds-border bg-ds-main p-0 text-ds-ink shadow-2xl outline-none backdrop:bg-black/35 backdrop:backdrop-blur-sm [&_:focus-visible]:outline [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-accent"
    >
      <div className="flex max-h-[calc(100dvh-32px)] flex-col">
        <header className="shrink-0 px-4 pt-4 min-[440px]:px-6 min-[440px]:pt-5">
          <div className="mb-3 flex items-center gap-2.5">
            <SubagentIcon size={20} className="text-accent" aria-hidden />
            <h2 id={`${id}-title`} className="text-[17px] font-semibold">{title}</h2>
            <button type="button" aria-label={t('close', 'Close')} disabled={saving} onClick={cancel}
              className="-mr-1.5 ml-auto rounded-lg p-1.5 text-ds-muted hover:bg-ds-hover hover:text-ds-ink">
              <X size={17} />
            </button>
          </div>
          <div role="tablist" aria-label={title} className="flex gap-1 rounded-xl bg-ds-subtle p-1">
            {tabs.map((key) => (
              <button
                key={key} id={`${id}-${key}`} type="button" role="tab" aria-selected={tab === key}
                aria-controls={`${id}-page`} tabIndex={tab === key ? 0 : -1} disabled={saving}
                onClick={() => setTab(key)}
                onKeyDown={(event) => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                  event.preventDefault()
                  const next = event.key === 'Home' ? 'basic' : event.key === 'End' ? 'permissions'
                    : key === 'basic' ? 'permissions' : 'basic'
                  setTab(next)
                  event.currentTarget.ownerDocument.getElementById(`${id}-${next}`)?.focus()
                }}
                className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[9px] px-1 py-1.5 text-[13px] font-medium transition ${
                  tab === key ? 'bg-[var(--ds-surface-elevated)] text-ds-ink shadow-sm' : 'text-ds-muted hover:text-ds-ink'
                }`}
              >
                {key === 'basic' ? t('subagentProfile.basic', 'Basic information') : (
                  <>
                    {t('agentsView.tabPermissions', 'Permissions')}
                    <span className="hidden rounded-md bg-accent-soft px-1.5 py-px text-[10.5px] text-accent min-[440px]:inline">{scopeLabels[scope]}</span>
                  </>
                )}
              </button>
            ))}
          </div>
        </header>

        <div key={tab} id={`${id}-page`} role="tabpanel" aria-labelledby={`${id}-${tab}`}
          className="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 min-[440px]:px-6">
          <fieldset disabled={saving} className="min-w-0 space-y-3.5">
            {tab === 'basic' ? (
              <>
                <div className="flex items-center gap-4">
                  {avatar}
                  <div className="min-w-0 flex-1">
                    <Field label={t('subagentProfile.name', 'Role name')}>
                      <input data-dialog-initial disabled={builtin} value={d.name} className={fieldClass}
                        placeholder={t('subagentProfile.nameHint', 'e.g. Code reviewer')}
                        onChange={(event) => set('name', event.target.value)} />
                    </Field>
                    {!builtin && (
                      <div role="group" aria-label={t('agentsView.fColor', 'Color')} className="mt-2 flex flex-wrap gap-1.5">
                        {PRESET_COLORS.map((color) => (
                          <button key={color} type="button" aria-label={`${t('agentsView.fColor', 'Color')}: ${color}`}
                            aria-pressed={d.color === color} onClick={() => set('color', color)}
                            className="grid h-6 w-6 place-items-center rounded-full transition-transform hover:scale-110">
                            <span style={{ backgroundColor: color, color }} className={`grid h-[18px] w-[18px] place-items-center rounded-full ${d.color === color ? 'outline outline-2 outline-offset-2' : ''}`}>
                              {d.color === color && <Check size={12} strokeWidth={3} className="text-white" />}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <Field label={t('agentsView.fDesc', 'Description')}>
                  <input data-dialog-initial={builtin || undefined} value={d.description ?? ''} className={fieldClass}
                    placeholder={t('subagentProfile.descriptionHint', 'Describe the role’s expertise and when to use it')}
                    onChange={(event) => set('description', event.target.value || undefined)} />
                </Field>
                <div className={columns}>
                  <Field label={t('subagentProfile.mode', 'Usage')}>
                    <select className={fieldClass} value={d.mode} onChange={(event) => set('mode', event.target.value as KunSubagentProfileV1['mode'])}>
                      <option value="subagent">{t('agentsView.modeDelegate', 'Delegate')}</option>
                      <option value="primary">{t('agentsView.modePersona', 'Primary')}</option>
                      <option value="all">{t('agentsView.modeBoth', 'Both')}</option>
                    </select>
                  </Field>
                  <Field label={t('subagentProfile.engine', 'Engine')}>
                    <select className={fieldClass} value={d.harnessId ?? ''} onChange={(event) => selectRoute(event.target.value || undefined)}>
                      <option value="">{t('subagentProfile.native', 'Kun (native)')}</option>
                      {d.harnessId && !engines.some((row) => row.definition.id === d.harnessId) && (
                        <option value={d.harnessId} disabled>{harness?.definition.displayName ?? d.harnessId}</option>
                      )}
                      {engines.map(({ definition }) => <option key={definition.id} value={definition.id}>{definition.displayName}</option>)}
                    </select>
                  </Field>
                  {harness && harness.definition.credentialModes.length > 1 && (
                    <Field label={tSettings('adeSettings.profileCredentialMode', 'Credentials')}>
                      <select className={fieldClass} value={d.credentialMode ?? ''}
                        onChange={(event) => selectRoute(d.harnessId, (event.target.value || undefined) as KunSubagentProfileV1['credentialMode'])}>
                        <option value="">{tSettings('adeSettings.profileCredentialDefault', 'Harness default')}</option>
                        {harness.definition.credentialModes.map((mode) => (
                          <option key={mode} value={mode}>{t(harnessCredentialLabelKey(harness.definition.id, mode))}</option>
                        ))}
                      </select>
                    </Field>
                  )}
                  {d.harnessId && aliasProfiles.length > 0 && (
                    <Field label={t('agentEnablement.alias')}>
                      <select className={fieldClass} value={d.gatewayBinding ? JSON.stringify(d.gatewayBinding) : ''}
                        onChange={(event) => {
                          const selected = aliasProfiles.find((profile) => JSON.stringify(profile.gatewayBinding) === event.target.value)
                          const alias = aliasModels?.find((entry) => entry.routeId === selected?.gatewayBinding?.main.routeId)
                          setD((profile) => ({ ...profile, gatewayBinding: selected?.gatewayBinding,
                            ...(selected ? { credentialMode: 'kun-gateway', providerId: undefined, model: alias?.modelId } : {}) }))
                        }}>
                        <option value="">{t('agentEnablement.chooseProvider')}</option>
                        {aliasProfiles.map(({ gatewayBinding }) => (
                          <option key={JSON.stringify(gatewayBinding)} value={JSON.stringify(gatewayBinding)}>
                            {aliasModels?.find((entry) => entry.routeId === gatewayBinding?.main.routeId)?.label ?? gatewayBinding?.main.routeId}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                </div>
                <div className={columns}>
                  <div className="min-w-0 [&>div>button]:rounded-[10px] [&>div>button]:text-[13px]">
                    <span className="mb-1 block text-xs font-medium text-ds-muted">{t('agentsView.fModel', 'Model')}</span>
                    {d.gatewayBinding ? (
                      <code className={`${fieldClass} truncate`} title={d.model}>{d.model || d.gatewayBinding.main.routeId}</code>
                    ) : (
                      <ModelSelect stretch ariaLabel={t('agentsView.fModel', 'Model')} groups={modelGroups}
                        value={d.model ?? ''} providerId={d.providerId ?? ''}
                        onChange={(model, providerId) => setD((p) => ({ ...p, model: model || undefined,
                          providerId: !model && managedAccountForRoute(p.harnessId, p.credentialMode) ? p.providerId : providerId || undefined }))} />
                    )}
                  </div>
                  <Field label={t('subagentsPanel.reasoning', 'Reasoning')}>
                    <select className={fieldClass} value={d.reasoningEffort ?? 'auto'}
                      onChange={(event) => {
                        const effort = efforts.find((option) => option.id === event.target.value)?.id
                        set('reasoningEffort', effort)
                      }}>
                      {efforts.map(({ id: effort, labelKey }) => <option key={effort} value={effort}>{t(labelKey, effort)}</option>)}
                    </select>
                  </Field>
                </div>
                {d.harnessId && (
                  <Field label={tSettings('adeSettings.profileDelegationNotes', 'Best for')}>
                    <textarea rows={2} value={d.delegationNotes ?? ''} className={`${fieldClass} resize-y`}
                      placeholder={tSettings('adeSettings.profileDelegationNotesHint')}
                      onChange={(event) => set('delegationNotes', event.target.value || undefined)} />
                  </Field>
                )}
                <Field label={tSettings('adeSettings.profileOwns')}>
                  <textarea data-subagent-owns rows={2} maxLength={300} value={d.owns ?? ''} className={`${fieldClass} resize-y`}
                    placeholder={tSettings('adeSettings.profileOwnsHint')}
                    onChange={(event) => set('owns', event.target.value || undefined)} />
                </Field>
                <Field label={t('agentsView.fSystemPrompt', 'System prompt')}>
                  <textarea rows={3} value={d.systemPrompt ?? ''} className={`${fieldClass} resize-y`}
                    placeholder={t('subagentProfile.promptHint', 'Describe how this role should work and what it should avoid')}
                    onChange={(event) => set('systemPrompt', event.target.value || undefined)} />
                </Field>
                {!isNew && <SubagentRosterStatus profileId={initial.id} />}
              </>
            ) : (
              <>
                <div className="flex items-center gap-3">
                  {avatar}
                  <div className="min-w-0">
                    <p className="truncate text-[15px] font-semibold">{d.name.trim() || t('subagentProfile.untitled', 'Untitled role')}</p>
                    {d.description && <p className="mt-0.5 truncate text-xs text-ds-muted" title={d.description}>{d.description}</p>}
                  </div>
                </div>
                <ProfilePermissions profile={d} setProfile={setD} scope={scope} setScope={setScope} labels={scopeLabels} catalog={catalog} />
              </>
            )}
          </fieldset>
        </div>

        <footer className="shrink-0 border-t border-ds-border px-4 py-3 min-[440px]:px-6 min-[440px]:py-4">
          {error && <p role="alert" className="mb-2 max-h-16 overflow-y-auto break-words text-xs text-ds-danger">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto flex min-w-0 items-center gap-1.5 text-xs text-ds-muted">
              <ShieldCheck size={15} aria-hidden />
              <span className="truncate">{scopeLabels[scope]}</span>
            </span>
            <button data-settings-action="secondary" data-settings-size="default" type="button" disabled={saving}
              onClick={cancel} className="rounded-[10px] border border-ds-border px-4 py-2 text-[13px] hover:bg-ds-hover disabled:opacity-50">
              {t('agentsView.cancel', 'Cancel')}
            </button>
            <button data-settings-action="primary" data-settings-size="default" type="button" disabled={saving}
              onClick={() => void save()} className="rounded-[10px] bg-accent px-5 py-2 text-[13px] font-medium text-white hover:bg-accent-tint/90 disabled:opacity-60">
              {saving ? t('subagentProfile.saving', 'Saving…') : isNew ? t('agentsView.create', 'Create') : t('agentsView.save', 'Save')}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs font-medium text-ds-muted">{label}</span>
      {children}
    </label>
  )
}
