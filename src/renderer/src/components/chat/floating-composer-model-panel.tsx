import { capabilityFieldKnown } from '../../../../../kun/src/contracts/model-metadata-evidence.js'
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from 'react'
import type { TFunction } from 'i18next'
import { Check, ChevronRight, X } from 'lucide-react'
import { KubaiSearch as Search, KubaiSliders as Settings2, KubaiZap as Zap } from '../icons/kubai-main-icons'
import { modelSupportsImageInput } from '@shared/app-settings-provider-core'
import type { ComposerFastModeState, ComposerSpeedOption, ComposerSpeedTier } from './composer-fast-mode'
import { ComposerModelSourceIcon } from './ComposerModelSourceIcon'
import { DevinModelList } from './DevinModelList'
import {
  UNGROUPED_MODEL_PROVIDER_ID,
  composerModelDisplayName,
  composerModelMenuItemSelected,
  composerReasoningEffortForRailKey,
  filterComposerModelIds,
  modelProfileForModel,
  orderComposerReasoningRailEfforts,
  type ComposerModelMenuGroup,
  type ComposerReasoningEffort
} from './floating-composer-model-picker-logic'
import { ModelCapabilityBadge } from './floating-composer-model-picker-rows'
import { ComposerProviderModelSections } from './ComposerProviderModelSections'
import { providerModelSections, providerSectionModelName } from './composer-provider-model-sections'
import { ComposerModelRowEffort, ComposerModelRowEngines } from './ComposerModelRowControls'
import type { ModelEngineOption } from './composer-model-engines'

/** Show the filter only when scanning the list stops being quick. */
export const COMPOSER_MODEL_FILTER_THRESHOLD = 8
/** Up to this many models every provider starts expanded. */
export const COMPOSER_MODEL_EXPAND_ALL_THRESHOLD = 12

export type ComposerReasoningOption = { id: ComposerReasoningEffort; labelKey: string }
export type ComposerAccountSettingsAction = { label: string; open: () => void }

/** Intensity levels shown as segments; Auto is the leading segment, ahead of these. */
export function composerReasoningLevels(options: readonly ComposerReasoningOption[]): ComposerReasoningEffort[] {
  return orderComposerReasoningRailEfforts(options.map((option) => option.id)).filter((effort) => effort !== 'auto')
}

/** Providers expanded when the panel opens: all of them for short lists, otherwise the current one. */
export function initialExpandedModelGroups(groups: readonly ComposerModelMenuGroup[], selectedProviderId: string | null): Set<string> {
  const total = groups.reduce((sum, group) => sum + group.modelIds.length, 0)
  if (groups.length <= 1 || total <= COMPOSER_MODEL_EXPAND_ALL_THRESHOLD) return new Set(groups.map((group) => group.providerId))
  return new Set([selectedProviderId ?? groups[0]!.providerId])
}

type ComposerModelPanelProps = {
  t: TFunction<'common'>
  panelRef: RefObject<HTMLDivElement | null>
  style: CSSProperties
  id?: string
  describedBy?: string
  locked: boolean
  modelsLocked?: boolean
  catalogKey?: string
  beforeModels?: ReactNode
  reasoningEnabled: boolean
  reasoningScope?: 'task'
  reasoningUnavailable?: 'unsupported' | 'unknown'
  reasoningInherited?: boolean
  reasoningOptions: ComposerReasoningOption[]
  autoReasoningHint: string
  currentReasoning: ComposerReasoningEffort
  onReasoningChange?: (effort: ComposerReasoningEffort) => void
  fastModeState: ComposerFastModeState
  fastModeEnabled: boolean
  onFastModeToggle?: () => void
  speedOptions?: ComposerSpeedOption[]
  speedTier?: ComposerSpeedTier
  onSpeedTierChange?: (tier: ComposerSpeedTier) => void
  groups: ComposerModelMenuGroup[]
  selectedProviderId: string | null
  currentModel: string
  emptyModelMessage?: string
  needsProviderSetup: boolean
  onConfigureProviders?: () => void
  accountSettings?: ComposerAccountSettingsAction
  onPickModel: (modelId: string, providerId?: string) => void
  onClose: () => void
  /** Shown under the model list without replacing the footer. */
  notice?: ReactNode
  footer?: ReactNode
  /** Agent rail rendered as a left column; its overlays cover the whole panel. */
  rail?: ReactNode
  /** Other Agents that can run a model; shown as icons on its row. */
  engines?: { options: (modelId: string) => ModelEngineOption[]; onSwitch: (option: ModelEngineOption, modelId: string) => void }
  /** Offers reasoning below the selected model; 'only' omits the separate section. */
  inlineEffort?: boolean | 'only'
}

export function ComposerModelPanel(props: ComposerModelPanelProps): ReactElement {
  const { t, panelRef, style, reasoningEnabled, fastModeState, notice, footer, needsProviderSetup, onConfigureProviders, onClose } = props
  const settings = props.accountSettings ?? (onConfigureProviders && !footer && !needsProviderSetup && !props.emptyModelMessage
    ? { label: t('composerConfigureProviders'), open: onConfigureProviders } : undefined)
  const showReasoning = (reasoningEnabled && props.inlineEffort !== 'only') || Boolean(props.reasoningUnavailable) || fastModeState !== 'hidden'
  const body = (
    <>
      {props.reasoningScope === 'task' ? <div className="flex shrink-0 items-center justify-between gap-3 border-b border-ds-border-muted px-4 py-2.5">
        <span className="text-[13px] font-semibold text-ds-ink">{t('composerModelControls')}</span>
        <button type="button" aria-label={t('dispatchIntent.reasoningClose')} onClick={onClose}
          className="rounded-md p-1 text-ds-muted hover:bg-ds-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div> : null}
      {props.speedOptions?.length ? <ComposerSpeedSection {...props} options={props.speedOptions} /> : null}
      {showReasoning ? <ComposerReasoningSection {...props} /> : null}
      {props.beforeModels ? <div className="shrink-0 border-b border-ds-border-muted">{props.beforeModels}</div> : null}
      <ComposerModelList key={props.catalogKey} {...props} />
      {notice ? <div className="shrink-0 border-t border-ds-border-muted">{notice}</div> : null}
      {footer ? <div className="shrink-0 border-t border-ds-border-muted">{footer}</div> : null}
      {settings ? (
          <button
            type="button"
            onClick={() => {
              onClose()
              settings.open()
            }}
            className="flex h-9 w-full shrink-0 items-center gap-2 border-t border-ds-border-muted px-4 text-[12.5px] font-medium text-ds-muted outline-none transition hover:bg-ds-hover hover:text-ds-ink focus-visible:bg-ds-hover"
          >
            <Settings2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.9} />
            {settings.label}
          </button>
        ) : null}
    </>
  )
  return (
    <div
      ref={panelRef}
      id={props.id}
      role="dialog"
      aria-label={t('composerModelControls')}
      aria-describedby={props.describedBy}
      style={style}
      data-composer-model-panel
      data-has-agent-rail={props.rail ? '' : undefined}
      className={`ds-composer-model-panel fixed z-[1000] flex ${props.rail ? 'flex-row' : 'flex-col'} ds-no-drag overflow-hidden rounded-[14px] border border-ds-border bg-white text-[13px] text-ds-muted shadow-[0_18px_52px_rgba(20,30,50,0.18),0_2px_6px_rgba(20,30,50,0.06)] dark:bg-ds-card`}
    >
      {props.rail ? (
        <>
          {props.rail}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{body}</div>
        </>
      ) : body}
    </div>
  )
}

function ComposerSpeedSection({
  t, options, speedTier = 'standard', onSpeedTierChange
}: ComposerModelPanelProps & { options: ComposerSpeedOption[] }): ReactElement {
  const selected = options.some((option) => option.id === speedTier) ? speedTier : 'standard'
  const labelFor = (option: ComposerSpeedOption): string => option.name?.trim() || t(
    option.id === 'priority' ? 'composerSpeedFast' : option.id === 'ultrafast' ? 'composerSpeedUltrafast' : 'composerSpeedStandard'
  )
  const hintFor = (option: ComposerSpeedOption): string => option.description?.trim() || t(
    option.id === 'priority' ? 'composerSpeedFastHint' : option.id === 'ultrafast' ? 'composerSpeedUltrafastHint' : 'composerSpeedStandardHint'
  )
  return (
    <div className="shrink-0 border-b border-ds-border-muted px-1.5 py-1.5" data-composer-speed-section>
      <div role="radiogroup" aria-label={t('composerSpeedLabel')} className="flex flex-col">
        {options.map((option) => {
          const checked = option.id === selected
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={checked}
              data-composer-speed={option.id}
              disabled={!onSpeedTierChange}
              onClick={() => { if (!checked) onSpeedTierChange?.(option.id) }}
              className={`flex items-start gap-2 rounded-lg px-2.5 py-2 text-left enabled:hover:bg-ds-hover disabled:cursor-default ${checked ? 'bg-ds-hover' : ''}`}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium text-ds-ink">{labelFor(option)}</span>
                <span className="block text-[12px] leading-4 text-ds-muted">{hintFor(option)}</span>
              </span>
              {checked ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-ds-ink" aria-hidden /> : <span className="mt-0.5 h-4 w-4 shrink-0" />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function ComposerReasoningSection({
  t, locked, reasoningEnabled, reasoningScope, reasoningUnavailable, reasoningInherited, reasoningOptions, autoReasoningHint, currentReasoning, onReasoningChange,
  fastModeState, fastModeEnabled, onFastModeToggle, speedOptions
}: ComposerModelPanelProps): ReactElement {
  const levels = useMemo(() => composerReasoningLevels(reasoningOptions), [reasoningOptions])
  const autoSupported = reasoningOptions.some((option) => option.id === 'auto')
  const autoActive = currentReasoning === 'auto'
  const rail = useMemo(() => (autoSupported ? (['auto', ...levels] as ComposerReasoningEffort[]) : levels), [autoSupported, levels])
  const labelFor = (effort: ComposerReasoningEffort): string =>
    t(reasoningOptions.find((option) => option.id === effort)?.labelKey ?? 'composerReasoningMax')
  const focusIndex = Math.max(0, rail.indexOf(currentReasoning))
  const onSegmentsKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (locked) return
    const next = composerReasoningEffortForRailKey(rail, currentReasoning, event.key)
    if (!next) return
    event.preventDefault()
    onReasoningChange?.(next)
    const group = event.currentTarget
    window.requestAnimationFrame(() => group.querySelector<HTMLButtonElement>(`[data-reasoning-effort="${next}"]`)?.focus())
  }
  const fastSupported = fastModeState === 'supported'
  const fastActive = fastSupported && fastModeEnabled
  const fastLabel = !fastSupported
    ? t(fastModeState === 'unsupported' ? 'composerFastModeUnsupported' : 'composerFastModeUnverified')
    : t(fastActive ? 'composerFastModeOn' : 'composerFastModeOff')
  const fastDisabled = !fastSupported || locked
  return (
    <div className={`shrink-0 border-b border-ds-border-muted px-3.5 pb-3 pt-3${reasoningScope ? ' min-h-[128px]' : ''}`} data-composer-reasoning-section>
      {reasoningUnavailable ? <div data-composer-reasoning-unavailable={reasoningUnavailable}>
        <span className="text-[12.5px] font-semibold text-ds-ink">{t('composerReasoning')}</span>
        <p className="mt-2 rounded-lg bg-ds-hover px-3 py-2 text-[12px] text-ds-ink">
          {t(reasoningUnavailable === 'unknown' ? 'dispatchIntent.reasoningUnknown' : 'dispatchIntent.reasoningUnsupported')}
        </p>
        <p className="mt-2 text-[11.5px] leading-5 text-ds-muted">
          {t(reasoningUnavailable === 'unknown' ? 'dispatchIntent.reasoningUnknownHint' : 'dispatchIntent.reasoningUnsupportedHint')}
        </p>
      </div> : null}
      {reasoningEnabled ? (
        <>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[12.5px] font-semibold text-ds-ink">{t('composerReasoning')}</span>
            <span className="text-[11.5px] text-ds-faint" aria-hidden="true">
              {autoActive ? autoReasoningHint : `${t('composerReasoningFaster')} ↔ ${t('composerReasoningSmarter')}`}
            </span>
          </div>
          {rail.length > 0 ? (
            <div
              role="radiogroup"
              aria-label={t('composerReasoning')}
              aria-disabled={locked || undefined}
              onKeyDown={onSegmentsKeyDown}
              className="ds-composer-reasoning-segments mt-2.5"
            >
              {rail.map((effort, index) => {
                const checked = effort === currentReasoning
                return (
                  <button
                    key={effort}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    tabIndex={index === focusIndex ? 0 : -1}
                    disabled={locked}
                    data-reasoning-effort={effort}
                    title={effort === 'auto' ? autoReasoningHint : effort === 'kun-ultra' ? t('composerKunUltraHint') : undefined}
                    onClick={() => {
                      if (!checked || reasoningInherited) onReasoningChange?.(effort)
                    }}
                    className={`ds-composer-reasoning-segment${checked ? ' is-checked' : ''}${checked && effort === 'max' ? ' is-maximum' : ''}`}
                  >
                    {reasoningScope && checked ? <Check className="mr-1 inline h-3 w-3" aria-hidden /> : null}
                    {labelFor(effort)}
                  </button>
                )
              })}
            </div>
          ) : null}
          {currentReasoning === 'kun-ultra' && !reasoningInherited ? (
            <p className="mt-2 text-[11.5px] leading-5 text-ds-muted">{t('composerKunUltraHint')}</p>
          ) : null}
          {reasoningInherited ? <p className="mt-2 text-[11.5px] leading-5 text-ds-muted" data-composer-reasoning-inherited>
            {t('dispatchIntent.reasoningInherited')}
          </p> : null}
        </>
      ) : null}
      {fastModeState !== 'hidden' && !speedOptions?.length ? (
        <div className={`flex flex-wrap items-center gap-2${reasoningEnabled ? ' mt-2.5' : ''}`}>
          <button
            type="button"
            aria-pressed={fastActive}
            aria-disabled={fastDisabled}
            aria-label={fastLabel}
            title={fastSupported ? `${fastLabel} — ${t('composerFastModeHint')}` : fastLabel}
            onClick={() => {
              if (!fastDisabled) onFastModeToggle?.()
            }}
            className={`ds-composer-panel-toggle is-fast${fastActive ? ' is-on' : ''}${fastDisabled ? ' is-unavailable' : ''}`}
          >
            <Zap className={`h-3 w-3 shrink-0${fastActive ? ' fill-current' : ''}`} strokeWidth={2} />
            {t('composerFastModeLabel')}
          </button>
        </div>
      ) : null}
    </div>
  )
}

function ComposerModelList({
  t, groups, selectedProviderId, currentModel, emptyModelMessage, needsProviderSetup,
  onConfigureProviders, onPickModel, onClose, currentReasoning, reasoningOptions,
  engines, inlineEffort, reasoningEnabled, onReasoningChange, locked, modelsLocked = locked, beforeModels
}: ComposerModelPanelProps): ReactElement {
  const [filter, setFilter] = useState('')
  const [expanded, setExpanded] = useState(() => initialExpandedModelGroups(groups, selectedProviderId))
  const listRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const totalModels = groups.reduce((sum, group) => sum + group.modelIds.length, 0)
  const devinOnly = groups.length === 1 && groups[0]!.nativeHarnessId === 'devin'
  const showFilter = !devinOnly && totalModels > COMPOSER_MODEL_FILTER_THRESHOLD
  const query = filter.trim()
  const visibleGroups = groups.map((group) => ({
    group,
    modelIds: query && group.nativeHarnessId !== 'devin' ? filterComposerModelIds(group.modelIds, query, group.modelInfo) : group.modelIds
  })).filter((entry) => entry.modelIds.length > 0)
  const collapsible = groups.length > 1 && !query

  useEffect(() => {
    if (showFilter && !beforeModels) searchRef.current?.focus({ preventScroll: true })
    const selected = listRef.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')
    if (typeof selected?.scrollIntoView === 'function') selected.scrollIntoView({ block: 'nearest' })
    // Focus on open only; task-scoped selections keep this list mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const renderRow = (group: ComposerModelMenuGroup, id: string, shortName?: string): ReactElement => {
    const profile = modelProfileForModel(group, id)
    const selected = composerModelMenuItemSelected({ groupProviderId: group.providerId, selectedProviderId, currentModel, modelId: id })
    const fullName = group.modelInfo?.[id]?.displayName ?? id
    const title = shortName ?? composerModelDisplayName(id, group.modelInfo?.[id]?.displayName, group.modelIds)
    const engineOptions = engines && !locked ? engines.options(id) : []
    const rowEffort = selected && inlineEffort && reasoningEnabled
    const row = (
      <button
        type="button"
        role="menuitemradio"
        aria-checked={selected}
        disabled={modelsLocked}
        data-model-nav
        title={fullName === id ? id : `${fullName} (${id})`}
        onClick={() => onPickModel(id, group.providerId === UNGROUPED_MODEL_PROVIDER_ID ? undefined : group.providerId)}
        className={`flex min-h-[34px] w-full items-center gap-2 rounded-lg px-2.5 text-left outline-none transition focus-visible:bg-ds-hover ${
          selected ? 'bg-accent-soft text-ds-ink' : 'text-ds-ink hover:bg-ds-hover'
        }`}
      >
        <span className={`min-w-0 flex-1 truncate text-[13px]${selected ? ' font-semibold' : ''}`}>{title}</span>
        {group.extensionProvider ? (
          <span
            data-local-extension-badge
            className="shrink-0 rounded-full border border-accent/30 bg-accent/8 px-1.5 py-0.5 text-[10px] font-medium leading-none text-accent"
          >
            {t('composerModelLocalBadge', { defaultValue: 'Local' })}
          </span>
        ) : null}
        {!profile || !capabilityFieldKnown(profile, 'inputModalities') ? null : modelSupportsImageInput(profile)
          ? <ModelCapabilityBadge kind="vision" label={t('composerModelVision')} />
          : <ModelCapabilityBadge kind="text" label={t('composerModelTextOnly')} />}
        <span className="flex w-4 shrink-0 justify-center">
          {selected ? <Check className="h-3.5 w-3.5 text-accent" strokeWidth={2.4} /> : null}
        </span>
      </button>
    )
    if (engineOptions.length === 0 && !rowEffort) return <Fragment key={`${group.providerId}:${id}`}>{row}</Fragment>
    return (
      <div key={`${group.providerId}:${id}`} className="ds-model-row" data-model-row>
        <div className="ds-model-row-main">
          {row}
          {engineOptions.length > 0 && engines ? (
            <ComposerModelRowEngines options={engineOptions} modelId={id} locked={locked} onSwitch={engines.onSwitch} t={t} />
          ) : null}
        </div>
        {rowEffort ? <ComposerModelRowEffort options={reasoningOptions} current={currentReasoning} locked={locked} onChange={onReasoningChange} t={t} /> : null}
      </div>
    )
  }

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-model-nav]:not(:disabled)') ?? [])
    if (items.length === 0) return
    event.preventDefault()
    const index = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'ArrowDown'
      ? items[index < 0 ? 0 : Math.min(items.length - 1, index + 1)]
      : items[index <= 0 ? 0 : index - 1]
    next?.focus()
  }

  if (emptyModelMessage || needsProviderSetup) {
    return (
      <div className="min-h-0 flex-1 px-3.5 py-3">
        <p role="status" className="text-[12.5px] leading-5 text-ds-muted" data-model-catalog-empty={emptyModelMessage ? '' : undefined}>
          {emptyModelMessage ?? t('composerNoProviders')}
        </p>
        {needsProviderSetup && onConfigureProviders ? (
          <button
            type="button"
            onClick={() => {
              onClose()
              onConfigureProviders()
            }}
            className="mt-2.5 flex w-full items-center justify-center rounded-lg border border-ds-border bg-ds-subtle px-3 py-2 text-[12.5px] font-semibold text-ds-ink transition hover:bg-ds-hover"
          >
            {t('composerConfigureProviders')}
          </button>
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col pt-2">
      {showFilter ? (
        <label className="mx-2.5 mb-1.5 flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-ds-subtle px-2.5 text-ds-faint focus-within:ring-2 focus-within:ring-accent-tint/20">
          <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
          <input
            ref={searchRef}
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown') return
              event.preventDefault()
              listRef.current?.querySelector<HTMLElement>('[data-model-nav]:not(:disabled)')?.focus()
            }}
            aria-label={t('composerModelSearchPlaceholder')}
            placeholder={t('composerModelSearchPlaceholder')}
            className="h-full min-w-0 flex-1 bg-transparent text-[12.5px] font-medium text-ds-ink outline-none placeholder:text-ds-faint focus-visible:!outline-none focus-visible:!ring-0"
          />
        </label>
      ) : null}
      <div
        ref={listRef}
        role="menu"
        aria-label={t('composerModel')}
        onKeyDown={onListKeyDown}
        className={`min-h-0 flex-1 overscroll-contain px-1.5 pb-1.5 ${devinOnly ? 'flex flex-col overflow-hidden' : 'overflow-y-auto'}`}
      >
        {visibleGroups.length === 0 ? (
          <p className="px-2.5 py-2 text-[12.5px] font-medium text-ds-faint">{t('composerNoMatchingModels')}</p>
        ) : visibleGroups.map(({ group, modelIds }) => {
          const open = !collapsible || expanded.has(group.providerId)
          const icon = (
            <ComposerModelSourceIcon
              presetId={group.presetSource}
              providerId={group.providerId}
              agentId={group.agentIconId}
              isExtension={Boolean(group.extensionProvider)}
              className="h-3.5 w-3.5 shrink-0"
            />
          )
          return (
            <div key={group.providerId} role="group" aria-label={group.label} data-model-provider={group.providerId}>
              {groups.length > 1 || group.providerId !== UNGROUPED_MODEL_PROVIDER_ID ? (
                <button
                  type="button"
                  data-model-nav
                  aria-expanded={collapsible ? open : undefined}
                  disabled={!collapsible}
                  onClick={() => setExpanded((current) => {
                    const next = new Set(current)
                    if (next.has(group.providerId)) next.delete(group.providerId)
                    else next.add(group.providerId)
                    return next
                  })}
                  className="flex h-7 w-full items-center gap-2 rounded-md px-2.5 text-[11.5px] font-semibold text-ds-faint outline-none transition enabled:hover:bg-ds-hover enabled:hover:text-ds-muted focus-visible:bg-ds-hover disabled:cursor-default"
                >
                  {icon}
                  <span className="min-w-0 flex-1 truncate text-left">{group.label}</span>
                  {collapsible ? (
                    <>
                      <span className="font-normal tabular-nums">{group.modelIds.length}</span>
                      <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform${open ? ' rotate-90' : ''}`} strokeWidth={1.9} />
                    </>
                  ) : null}
                </button>
              ) : null}
              {!open ? null : group.nativeHarnessId === 'devin' ? (
                <DevinModelList
                  key={group.providerId}
                  group={group}
                  currentModel={currentModel}
                  currentReasoning={currentReasoning}
                  reasoningOptions={reasoningOptions}
                  maxHeight={380}
                  t={t}
                  selectionDisabled={modelsLocked}
                  onPick={(id) => onPickModel(id, group.providerId)}
                />
              ) : (() => {
                const sections = providerModelSections(group, modelIds)
                return sections
                  ? <ComposerProviderModelSections sections={sections} currentModel={currentModel} filtering={Boolean(query)}
                    expandAllAt={COMPOSER_MODEL_EXPAND_ALL_THRESHOLD} renderRow={(id) => renderRow(group, id, providerSectionModelName(group, id))} />
                  : modelIds.map((id) => renderRow(group, id))
              })()}
            </div>
          )
        })}
      </div>
    </div>
  )
}
