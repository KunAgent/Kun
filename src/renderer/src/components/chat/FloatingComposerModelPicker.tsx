import { publishPetModel } from '../../pets/pet-presence-client'
import { AgentModelCatalogFooter } from '../ade/AgentModelCatalogFooter'
import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { ComposerPickerPortalContext } from './composer-picker-portal-context'
import { createPortal } from 'react-dom'
import { AlertCircle, ChevronDown, Cpu } from 'lucide-react'
import { KubaiZap as Zap } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { isChatGptSubscriptionGroup } from '../../lib/codex-subscription-speed-catalog'
import { nativeReasoningHarness } from '@shared/app-settings-types-provider'
import {
  composerCodexSpeedOptions, composerCodexSpeedTarget, composerFastModeState,
  type ComposerFastModeState, type ComposerSpeedOption, type ComposerSpeedTier
} from './composer-fast-mode'
import { ComposerModelPanel, type ComposerAccountSettingsAction } from './floating-composer-model-panel'
import {
  buildComposerModelMenuGroups, buildComposerModelOptions, calculateFloatingMenuPlacement,
  composerModelDisplayName, currentBodyZoom, fullModelLabel, modelIdsMatch, normalizeComposerReasoningEffortValue,
  reasoningLabelKey, resolveComposerReasoningSelection, shouldShowProviderSetupPrompt,
  type ComposerModelMenuGroup,
  type ComposerReasoningEffort,
  type FloatingMenuPlacement
} from './floating-composer-model-picker-logic'
import { ComposerModelSourceIcon } from './ComposerModelSourceIcon'
import { AgentIcon } from '../agent-icon'
import { ComposerAgentRail, type ComposerAgentRailProps } from './ComposerAgentRail'
import { ComposerEffortQuickControl } from './ComposerEffortQuickControl'
import { modelEngineOptions, type ModelEngineOption } from './composer-model-engines'
import { useHarnessStore } from '../../store/harness-store'
import { providerModelSections, providerSectionModelName } from './composer-provider-model-sections'
import { credentialGroupFromKey, harnessModelGroupKey } from '../../lib/ade-composer-harness'
import { useComposerAgentCatalogPreview } from './use-composer-agent-catalog-preview'
import { namedClaudeAccountId } from '../../../../../kun/src/contracts/harness-accounts'

export type { ComposerReasoningEffort } from './floating-composer-model-picker-logic'
export {
  buildComposerModelMenuGroups,
  buildComposerModelOptions,
  calculateFloatingMenuPlacement,
  calculateFloatingReasoningPopoverPlacement,
  calculateFloatingSubmenuPlacement,
  composerMenuSupportsModel,
  composerModelMenuItemSelected,
  composerReasoningEffortForRailKey,
  composerReasoningEffortForRailPosition,
  composerReasoningEffortHasEnergyMotion,
  composerReasoningEffortRequestValue,
  composerReasoningRailPointerPosition,
  composerReasoningRailPosition,
  filterComposerModelIds,
  normalizeComposerReasoningEffort,
  orderComposerReasoningRailEfforts
} from './floating-composer-model-picker-logic'

/** The model and reasoning panel; wide enough for five reasoning segments. */
export const COMPOSER_MODEL_PANEL_WIDTH = 340
/** Extra width the Agent rail adds beside the model list. */
export const COMPOSER_MODEL_PANEL_RAIL_WIDTH = 52
export const COMPOSER_MODEL_PANEL_MAX_HEIGHT = 520

type Props = {
  agentHarnessId?: string
  compact: boolean
  /** `combobox` right-aligns the control when it stretches across a narrow toolbar. */
  mode: 'select' | 'combobox'
  composerModel: string
  composerProviderId?: string
  composerPickList: string[]
  composerModelGroups?: ModelProviderModelGroup[]
  /**
   * Why the menu has no models. Native Agents distinguish a failed live
   * lookup (`agent-failed`, with `emptyModelReason`) and a profile that is
   * still being checked (`agent-not-ready`) from a working Agent that simply
   * uses its own default model.
   */
  emptyModelState?: 'loading' | 'agent-default' | 'unavailable' | 'agent-failed' | 'agent-not-ready'
  /** Categorical failure code for `agent-failed` (agentUpdate.catalogError.*). */
  emptyModelReason?: string
  canChangeModel: boolean
  /** A live chat may edit the draft's speed while the model route is locked. */
  canChangeSpeed?: boolean
  /** Transport capability limit, independent of upstream model metadata. */
  allowedReasoningEfforts?: readonly ComposerReasoningEffort[]
  stretch?: boolean
  composerReasoningEffort?: string
  /** Task cards keep model and depth together without changing composer behavior. */
  reasoningScope?: 'task' | 'memory'
  onOpenChange?: (open: boolean) => void
  composerFastMode?: boolean
  composerSpeedTier?: ComposerSpeedTier
  showProviderInModelLabel?: boolean
  onComposerModelChange: (modelId: string, providerId?: string) => void
  onComposerReasoningEffortChange?: (effort: ComposerReasoningEffort) => void
  onComposerFastModeChange?: (enabled: boolean) => void
  onComposerSpeedTierChange?: (tier: ComposerSpeedTier) => void
  onConfigureProviders?: () => void
  accountSettings?: ComposerAccountSettingsAction
  /** Extra panel footer for Kun routes; external Agents show their catalog footer instead. */
  renderFooter?: (close: () => void) => ReactNode
  /** Panel notice under the model list, kept alongside the footer. */
  renderNotice?: (close: () => void, browseAgent?: (harnessId: string) => void) => ReactNode
  /** Adds the Agent rail to the panel and the engine badge to the trigger. */
  agentRail?: ComposerAgentRailProps & {
    kunModelGroups?: ModelProviderModelGroup[]
    /** A private picker may restrict the preview to its executable routes. */
    previewRow?: (row: ComposerAgentRailProps['controls']['rows'][number]) => ComposerAgentRailProps['controls']['rows'][number]
    previewCatalog?: (row: ComposerAgentRailProps['controls']['rows'][number], groups: ModelProviderModelGroup[]) => ModelProviderModelGroup[]
    onPickPreview?: (id: string, groups: ModelProviderModelGroup[], model: string, groupId?: string) => boolean
    onPickModel?: (harnessId: string, modelId: string, groupId?: string) => boolean
  }
  /** Splits the reasoning level into its own tap/scrub hot zone beside the model. */
  quickEffort?: boolean
}

/**
 * One composer control for the model, reasoning effort and Fast mode. The
 * trigger reads "model · effort"; the panel sets effort on top and lists the
 * models grouped by provider underneath.
 */
export function FloatingComposerModelPicker({
  agentHarnessId,
  compact,
  mode,
  composerModel,
  composerProviderId = '',
  composerPickList,
  composerModelGroups = [],
  emptyModelState,
  emptyModelReason,
  canChangeModel,
  canChangeSpeed = canChangeModel,
  allowedReasoningEfforts,
  stretch = false,
  composerReasoningEffort: configuredReasoningEffort,
  reasoningScope,
  onOpenChange,
  composerFastMode = false,
  composerSpeedTier,
  showProviderInModelLabel = false,
  onComposerModelChange,
  onComposerReasoningEffortChange,
  onComposerFastModeChange,
  onComposerSpeedTierChange,
  onConfigureProviders,
  accountSettings,
  renderFooter,
  renderNotice,
  agentRail,
  quickEffort = false
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const memoryScoped = reasoningScope === 'memory'
  const taskScoped = reasoningScope === 'task' || memoryScoped
  const composerReasoningEffort = configuredReasoningEffort ?? (taskScoped ? undefined : 'max')
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange
  const portalContainer = useContext(ComposerPickerPortalContext)
  const pickerRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<FloatingMenuPlacement | null>(null)
  const [browse, setBrowse] = useState<{ id: string; contextKey?: string } | null>(null)
  const railControls = agentRail?.controls
  const previewId = open && railControls && browse?.contextKey === railControls.contextKey &&
    browse && browse.id !== railControls.harnessId ? browse.id : undefined
  const previewRow = railControls?.rows.find((row) => row.definition.id === previewId)
  const rawPreview = useComposerAgentCatalogPreview(previewRow && agentRail?.previewRow ? agentRail.previewRow(previewRow) : previewRow, agentRail?.kunModelGroups)
  const preview = previewRow && agentRail?.previewCatalog
    ? { ...rawPreview, groups: agentRail.previewCatalog(previewRow, rawPreview.groups) } : rawPreview
  const previewGroups = previewId ? buildComposerModelMenuGroups({
    composerModelGroups: previewId === 'kun' ? agentRail?.kunModelGroups ?? [] : preview.groups,
    modelOptions: [], ungroupedLabel: t('composerOtherModels')
  }) : []
  useEffect(() => { if (!open) setBrowse(null) }, [open])
  const modelOptions = useMemo(() => buildComposerModelOptions(composerPickList), [composerPickList])
  const providerMenuGroups = useMemo<ComposerModelMenuGroup[]>(() => buildComposerModelMenuGroups({
    composerModelGroups,
    modelOptions,
    ungroupedLabel: t('composerOtherModels')
  }), [composerModelGroups, modelOptions, t])
  const currentModel = composerModel.trim()
  const pinnedAccount = Boolean((memoryScoped || accountSettings) && composerProviderId.trim())
  const sourceGroup = providerMenuGroups.find((group) => group.providerId === composerProviderId.trim() ||
    (pinnedAccount && credentialGroupFromKey(group.providerId)?.providerId === composerProviderId.trim()))
  const selectedProviderId = pinnedAccount ? sourceGroup?.providerId ?? null :
    (sourceGroup?.modelIds.some((id) => modelIdsMatch(id, currentModel)) ? sourceGroup.providerId : undefined) ?? providerMenuGroups.find((group) =>
    group.modelIds.some((id) => modelIdsMatch(id, currentModel))
  )?.providerId ?? ((!currentModel || currentModel === 'default') && providerMenuGroups.length === 1 && providerMenuGroups[0]?.nativeHarnessId
    ? providerMenuGroups[0].providerId
    : null)
  const selectedProviderGroup = providerMenuGroups.find((group) => group.providerId === selectedProviderId) ?? null
  const emptyModelMessage = emptyModelState && providerMenuGroups.length === 0
    ? emptyModelState === 'agent-failed'
      ? t('agentUpdate.composerFailedHint', { reason: t(`agentUpdate.catalogError.${emptyModelReason ?? 'unavailable'}`, {
        defaultValue: t('agentUpdate.catalogError.unavailable') }) })
      : t(emptyModelState === 'loading' ? 'composerModelsLoading'
        : emptyModelState === 'agent-not-ready' ? 'agentUpdate.composerNotReadyHint'
          : emptyModelState === 'unavailable' ? 'composerModelsUnavailableHint' : 'composerAgentDefaultModelHint')
    : accountSettings && providerMenuGroups.length === 0 ? t('planBuildAgentModelsEmpty') : undefined
  const needsProviderSetup = !accountSettings && !emptyModelMessage && shouldShowProviderSetupPrompt(providerMenuGroups)
  const offersLocalSetup = needsProviderSetup && !taskScoped && agentRail?.controls.discoverLocalAgents &&
    !agentRail.disabled && Boolean(onConfigureProviders)
  const petModel = needsProviderSetup ? '' : currentModel
  const previousPetModel = useRef({ model: petModel, provider: composerProviderId })
  useEffect(() => {
    const previous = previousPetModel.current
    previousPetModel.current = { model: petModel, provider: composerProviderId }
    if (taskScoped || !petModel || (previous.model === petModel && previous.provider === composerProviderId)) return
    const group = composerModelGroups.find((entry) => entry.providerId === composerProviderId)
    publishPetModel(petModel, group?.presetSource || group?.nativeHarnessId || composerProviderId, Boolean(previous.model))
  }, [petModel, composerProviderId, composerModelGroups, taskScoped])
  const reasoningSelection = resolveComposerReasoningSelection({ groups: providerMenuGroups, model: currentModel, harnessId: agentHarnessId ?? agentRail?.controls.harnessId,
    providerId: selectedProviderId, effort: composerReasoningEffort, allowedEfforts: allowedReasoningEfforts,
    requireReportedLevels: taskScoped })
  const usesCodexDefault = (selectedProviderGroup?.nativeHarnessId ?? agentHarnessId ?? agentRail?.controls.harnessId) === 'codex'
  const autoReasoningHint = t(usesCodexDefault ? 'composerReasoningCodexDefaultHint' : 'composerReasoningAutoHint')
  const reasoningOptions = usesCodexDefault
    ? reasoningSelection.options.map((option) => option.id === 'auto' ? { ...option, labelKey: 'composerReasoningDefault' } : option)
    : reasoningSelection.options
  const reasoningEnabled =
    !needsProviderSetup && !emptyModelMessage && Boolean(onComposerReasoningEffortChange) && reasoningOptions.length > 0
  const fastModeState: ComposerFastModeState = onComposerFastModeChange
    ? composerFastModeState(composerModelGroups, currentModel, composerProviderId)
    : 'hidden'
  const storedSpeed: ComposerSpeedTier = composerSpeedTier ?? (composerFastMode ? 'priority' : 'standard')
  const currentSpeedOptions = onComposerFastModeChange || onComposerSpeedTierChange
    ? composerCodexSpeedOptions(providerMenuGroups, currentModel, composerProviderId)
    : undefined
  const visibleSpeedOptions = (options: ComposerSpeedOption[] | undefined): ComposerSpeedOption[] | undefined => {
    if (!options?.length) return undefined
    const visible = onComposerSpeedTierChange ? options : options.filter((option) => option.id !== 'ultrafast')
    return visible.some((option) => option.id === 'priority' || option.id === 'ultrafast') ? visible : undefined
  }
  const activeSpeedOptions = visibleSpeedOptions(currentSpeedOptions)
  const activeSpeed = activeSpeedOptions?.some((option) => option.id === storedSpeed) ? storedSpeed : 'standard'
  const fastModeEnabled = activeSpeedOptions ? activeSpeed === 'priority' : fastModeState === 'supported' && composerFastMode
  const currentReasoning = reasoningSelection.current
  const defaultReasoningLabel = t(memoryScoped ? 'composerReasoningDefault' : 'dispatchIntent.reasoningDefault')
  const currentReasoningLabel = taskScoped && composerReasoningEffort === undefined
    ? defaultReasoningLabel
    : t(reasoningOptions.find((option) => option.id === currentReasoning)?.labelKey ?? reasoningLabelKey(currentReasoning))
  const reasoningUnavailable = taskScoped && (!memoryScoped || Boolean(currentModel)) && !needsProviderSetup && !emptyModelMessage && reasoningSelection.availability !== 'supported'
    ? reasoningSelection.availability : undefined
  const reasoningTriggerLabel = reasoningUnavailable === 'unsupported' ? t('dispatchIntent.reasoningUnavailable')
    : reasoningUnavailable === 'unknown' ? defaultReasoningLabel : currentReasoningLabel
  const canOpen = canChangeModel || (canChangeSpeed && Boolean(activeSpeedOptions)) ||
    Boolean(agentRail && !agentRail.disabled) ||
    (needsProviderSetup && Boolean(onConfigureProviders)) || Boolean(emptyModelMessage && accountSettings)
  const modelLabel = memoryScoped && !currentModel ? t('memoryExtractionChoose') : emptyModelMessage
    ? !emptyModelState ? emptyModelMessage : emptyModelState === 'loading' ? t('composerModelsLoading')
      : emptyModelState === 'unavailable' ? t('composerModelsUnavailable')
      : emptyModelState === 'agent-failed' && (!currentModel || currentModel === 'default') ? t('composerModelsUnavailable')
      : currentModel && currentModel !== 'default' ? fullModelLabel(currentModel, t('autoLabel')) : t('composerAgentDefaultModel')
    : needsProviderSetup
    ? t(offersLocalSetup ? 'composerLocalAgents.setup' : 'composerNoProvidersShort')
    : selectedProviderGroup?.modelInfo?.[currentModel]?.displayName ?? fullModelLabel(composerModel, t('autoLabel'))
  // A provider-qualified catalog ("OpenCode Zen/Big Pickle") or REST resource id
  // ("models/gemini-4-neon") shows the short name on the pill; the full name stays in the title.
  const showingCurrentModel = !needsProviderSetup && Boolean(currentModel) &&
    currentModel.toLowerCase() !== 'auto' && (
      !emptyModelMessage || (
        Boolean(emptyModelState) &&
        emptyModelState !== 'loading' &&
        emptyModelState !== 'unavailable' &&
        currentModel !== 'default'
      )
    )
  const shortModelLabel = !showingCurrentModel
    ? modelLabel
    : selectedProviderGroup && providerModelSections(selectedProviderGroup, selectedProviderGroup.modelIds)
      ? providerSectionModelName(selectedProviderGroup, currentModel)
      : composerModelDisplayName(
          currentModel,
          selectedProviderGroup?.modelInfo?.[currentModel]?.displayName,
          selectedProviderGroup?.modelIds
        )
  // The provider is its own span so a narrow composer can drop it and keep the model.
  const providerLabel = showProviderInModelLabel ? selectedProviderGroup?.label ?? '' : ''
  const externalEngineId = agentRail && agentRail.controls.harnessId !== 'kun' ? agentRail.controls.harnessId : null
  // The Agent's own sign-in already shows its mark as the model source.
  const engineBadgeId = needsProviderSetup || selectedProviderGroup?.agentIconId !== externalEngineId
    ? externalEngineId : null
  const splitEffort = quickEffort && reasoningScope !== 'task' && reasoningEnabled
  const harnessCatalogs = useHarnessStore((state) => state.models)
  const claudeAccounts = useHarnessStore((state) => state.claudeAccounts)
  const cursorGroups = useHarnessStore((state) => state.providerGroups.cursor?.groups)
  // Same model, other engine: only the main composer's rail knows the Agents and the thread scope.
  const engines = agentRail?.onPickModel && !previewId && !taskScoped ? {
    options: (modelId: string) => modelEngineOptions({
      modelId, currentHarnessId: agentRail.controls.harnessId, rows: agentRail.controls.rows, catalogs: harnessCatalogs, claudeAccounts, cursorGroups,
      canHost: (id) => (agentRail.controls.workspaceRoots?.length ?? 0) <= 1 || Boolean(agentRail.controls.supportsAdditionalRoots?.(id))
    }),
    onSwitch: (option: ModelEngineOption) => {
      const groupId = harnessModelGroupKey(option.account?.credentialMode ?? 'native-login', option.account?.providerId)
      if (!agentRail.onPickModel?.(option.harnessId, option.model, groupId)) return
      triggerRef.current?.focus()
      setOpen(false)
    }
  } : undefined
  const panelWidth = (reasoningScope === 'task' ? 388 : COMPOSER_MODEL_PANEL_WIDTH) + (agentRail ? COMPOSER_MODEL_PANEL_RAIL_WIDTH : 0)
  const controlsTitle = [
    externalEngineId ? agentRail?.controls.harnessLabel : undefined,
    selectedProviderGroup?.label,
    modelLabel,
    reasoningEnabled || reasoningUnavailable ? `${t('composerReasoning')} ${reasoningTriggerLabel}` : '',
    fastModeEnabled ? t('composerFastModeOn') : activeSpeed === 'ultrafast' ? t('composerSpeedUltrafast') : ''
  ].filter(Boolean).join(' / ')
  // The trigger is a content-sized pill: stretch only lets it shrink in a
  // cramped toolbar, it never grows, so it stays next to the right-side actions.
  const widthClass = stretch
    ? 'min-w-0 shrink max-w-[min(300px,48vw)]'
    : taskScoped ? 'min-w-0 shrink-0 max-w-[min(300px,60vw)]'
      : compact ? 'min-w-0 shrink-0 max-w-[232px]' : 'min-w-0 shrink-0 max-w-[min(300px,46vw)]'

  useEffect(() => {
    // A catalog refresh must never rewrite a saved background route.
    if (memoryScoped) return
    const rawReasoning = normalizeComposerReasoningEffortValue(composerReasoningEffort)
    if (rawReasoning === 'persistent' && reasoningSelection.availability === 'unknown' &&
      (!selectedProviderGroup || selectedProviderGroup.nativeHarnessId === 'codex' || isChatGptSubscriptionGroup(selectedProviderGroup))) return
    const modeHarness = rawReasoning === 'kun-ultra' ? 'kun' : nativeReasoningHarness(rawReasoning)
    if (modeHarness && modeHarness === (selectedProviderGroup?.nativeHarnessId ?? agentHarnessId) &&
      !selectedProviderGroup?.modelInfo && reasoningSelection.availability === 'unknown') return
    // A model with no levels hides the control, but must still clear an inherited native mode.
    const clearNativeMode = rawReasoning === 'persistent' || (modeHarness && reasoningSelection.availability === 'unsupported')
    if ((!reasoningEnabled && !clearNativeMode) || (taskScoped && composerReasoningEffort === undefined)) return
    if (rawReasoning !== currentReasoning) {
      onComposerReasoningEffortChange?.(currentReasoning)
    }
  }, [agentHarnessId, composerReasoningEffort, currentReasoning, onComposerReasoningEffortChange, reasoningEnabled,
    reasoningSelection.availability, selectedProviderGroup, taskScoped, memoryScoped])

  useEffect(() => { onOpenChangeRef.current?.(open) }, [open])
  useEffect(() => () => { onOpenChangeRef.current?.(false) }, [])

  useEffect(() => {
    if (!canOpen) setOpen(false)
  }, [canOpen])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (pickerRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      // Move focus before the panel unmounts so it never falls back to the body.
      triggerRef.current?.focus()
      setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) {
      setPlacement(null)
      return
    }
    const updatePlacement = (): void => {
      const trigger = triggerRef.current
      if (!trigger) return
      setPlacement(calculateFloatingMenuPlacement({
        anchorRect: trigger.getBoundingClientRect(),
        menuHeight: panelRef.current?.scrollHeight ?? 0,
        viewportHeight: window.innerHeight,
        viewportWidth: window.innerWidth,
        preferredWidth: panelWidth,
        maximumHeight: COMPOSER_MODEL_PANEL_MAX_HEIGHT,
        coordinateScale: currentBodyZoom()
      }))
    }
    updatePlacement()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePlacement)
    if (panelRef.current) resize?.observe(panelRef.current)
    window.addEventListener('resize', updatePlacement)
    window.addEventListener('scroll', updatePlacement, true)
    return () => {
      resize?.disconnect()
      window.removeEventListener('resize', updatePlacement)
      window.removeEventListener('scroll', updatePlacement, true)
    }
  }, [open, panelWidth])

  useEffect(() => {
    if (!open || !portalContainer) return
    const frame = requestAnimationFrame(() => panelRef.current?.querySelector<HTMLElement>(
      'input[type="search"], [aria-checked="true"], button:not(:disabled)')?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open, portalContainer])

  const panelStyle: CSSProperties = placement
    ? { left: `${placement.left}px`, top: `${placement.top}px`, width: `${placement.width}px`, maxHeight: `${placement.maxHeight}px` }
    : { left: 0, top: 0, width: `${panelWidth}px`, maxHeight: `${COMPOSER_MODEL_PANEL_MAX_HEIGHT}px`, visibility: 'hidden' }

  const renderPanel = (): ReactElement | null => {
    if (!open || !canOpen) return null
    const credential = credentialGroupFromKey(composerProviderId)
    const claudeAccountId = namedClaudeAccountId(agentHarnessId, credential?.mode ?? 'native-login',
      credential ? credential.providerId : composerProviderId)
    const customFooter = !memoryScoped && agentHarnessId && agentHarnessId !== 'kun'
      ? <AgentModelCatalogFooter harnessId={agentHarnessId} selectedModel={composerModel} claudeAccountId={claudeAccountId} />
      : renderFooter?.(() => { triggerRef.current?.focus(); setOpen(false) })
    const browseAgent = (id: string): void => setBrowse({ id, contextKey: railControls?.contextKey })
    const workspaceBlocked = Boolean(previewId && previewId !== 'kun' && (railControls?.workspaceRoots?.length ?? 0) > 1 &&
      !railControls?.supportsAdditionalRoots?.(previewId))
    const canPickPreview = canChangeModel && Boolean(agentRail?.onPickModel || agentRail?.onPickPreview) && !workspaceBlocked
    const panelGroups = previewId ? previewGroups : providerMenuGroups
    const previewNotice = previewId && !memoryScoped ? (
      <div className="px-3 py-2 text-[11.5px] leading-4 text-ds-muted" role="status" data-agent-catalog-preview={previewId}>
        <p className="font-medium text-ds-ink">{previewRow?.definition.displayName ?? (previewId === 'kun' ? 'Kun' : previewId)}</p>
        {workspaceBlocked ? <p data-agent-workspace-blocked>
          {t('adeHarnessPicker.catalogWorkspaceBlocked')}
        </p> : <p>{t(canPickPreview ? 'adeHarnessPicker.catalogNextMessage' : 'adeHarnessPicker.catalogReadOnly')}</p>}
      </div>
    ) : null
    const defaultGroupId = !memoryScoped && !previewGroups.length ? preview.defaultGroupId : undefined
    const previewEmpty = previewId && !previewGroups.length && previewId !== 'kun'
      ? t(defaultGroupId ? 'composerAgentDefaultModelHint' : preview.loading ? 'composerModelsLoading'
        : memoryScoped ? 'memoryExtractionNoRoute'
        : preview.error ? 'composerModelsUnavailableHint' : 'planBuildAgentModelsEmpty')
      : undefined
    const closePanel = (): void => { triggerRef.current?.focus(); setOpen(false) }
    const previewSpeedTarget = previewId === 'codex' ? composerCodexSpeedTarget(previewGroups, composerModel, '') : undefined
    const panelSpeedOptions = previewId && (memoryScoped || previewId !== 'codex') ? undefined
      : previewId === 'codex'
        ? visibleSpeedOptions(previewSpeedTarget
          ? composerCodexSpeedOptions(previewGroups, previewSpeedTarget.modelId, previewSpeedTarget.providerId) : undefined)
        : activeSpeedOptions
    const canPickSpeed = canChangeSpeed && (!previewId || canPickPreview)
    const changeSpeed = onComposerSpeedTierChange ?? (onComposerFastModeChange
      ? (tier: ComposerSpeedTier) => onComposerFastModeChange(tier === 'priority')
      : undefined)
    const pickPreviewModel = (modelId: string, providerId?: string): boolean =>
      Boolean(previewId && canPickPreview && (agentRail?.onPickPreview
        ? agentRail.onPickPreview(previewId, previewId === 'kun' ? agentRail.kunModelGroups ?? [] : preview.groups, modelId, providerId)
        : agentRail?.onPickModel?.(previewId, modelId, providerId)))
    const previewFooter = previewId && preview.systemLogin ? <AgentModelCatalogFooter harnessId={previewId} /> :
      preview.refresh ? <button type="button" className="px-3 py-2 text-[11px] hover:text-ds-ink" onClick={preview.refresh}>
        {t('agentUpdate.refreshModels')}
      </button> : undefined
    const panel = (
      <ComposerModelPanel
        t={t}
        panelRef={panelRef}
        style={panelStyle}
        locked={previewId ? !canPickPreview : !canChangeModel}
        catalogKey={previewId ?? railControls?.harnessId}
        reasoningEnabled={!previewId && reasoningEnabled}
        reasoningScope={memoryScoped ? undefined : reasoningScope}
        reasoningUnavailable={previewId && memoryScoped ? undefined : reasoningUnavailable}
        reasoningInherited={reasoningScope === 'task' && composerReasoningEffort === undefined}
        reasoningOptions={reasoningOptions}
        autoReasoningHint={autoReasoningHint}
        currentReasoning={currentReasoning}
        onReasoningChange={onComposerReasoningEffortChange}
        fastModeState={panelSpeedOptions?.length || previewId ? 'hidden' : fastModeState}
        fastModeEnabled={fastModeEnabled}
        onFastModeToggle={() => onComposerFastModeChange?.(!fastModeEnabled)}
        speedOptions={panelSpeedOptions}
        speedTier={storedSpeed}
        onSpeedTierChange={canPickSpeed ? changeSpeed : undefined}
        groups={panelGroups}
        selectedProviderId={previewId ? null : selectedProviderId}
        currentModel={previewId ? '' : currentModel}
        emptyModelMessage={previewId ? previewEmpty
          : offersLocalSetup ? t('composerLocalAgents.setupHint')
          : memoryScoped && needsProviderSetup && railControls?.rows.length ? t('memoryExtractionBrowseAgent') : emptyModelMessage}
        needsProviderSetup={previewId ? previewId === 'kun' && !previewGroups.length : needsProviderSetup}
        onConfigureProviders={!previewId || previewId === 'kun' ? onConfigureProviders : undefined}
        accountSettings={previewId ? undefined : accountSettings}
        onPickModel={(modelId, providerId) => {
          if (previewId) {
            if (!pickPreviewModel(modelId, providerId)) return
          } else {
            if (!canChangeModel) return
            onComposerModelChange(modelId, providerId)
          }
          if (!taskScoped) {
            closePanel()
          }
        }}
        onClose={closePanel}
        beforeModels={previewNotice}
        notice={previewId ? defaultGroupId && canPickPreview ? (
          <button type="button" data-agent-default-model className="m-2 rounded-lg px-2 py-1.5 font-medium text-accent hover:bg-ds-hover"
            onClick={() => { if (pickPreviewModel('default', defaultGroupId)) closePanel() }}>
            {t('composerAgentDefaultModel')}
          </button>
        ) : undefined : renderNotice?.(() => setOpen(false), agentRail && !agentRail.disabled ? browseAgent : undefined)}
        rail={agentRail ? <ComposerAgentRail controls={agentRail.controls} surface={agentRail.surface} disabled={agentRail.disabled}
          browsedHarnessId={previewId ?? agentRail.controls.harnessId} onBrowse={browseAgent} onClose={closePanel} t={t} /> : undefined}
        engines={engines}
        inlineEffort={splitEffort}
        footer={taskScoped ? <>{customFooter}<div className="flex items-center justify-between gap-3 px-4 py-2 text-[11.5px] text-ds-muted" data-dispatch-model-footer>
          <span>{t(memoryScoped ? 'memoryExtractionTitle' : 'dispatchIntent.reasoningScope')}</span>
          <button type="button" onClick={() => { triggerRef.current?.focus(); setOpen(false) }}
            className="rounded-md bg-ds-hover px-3 py-1 text-[12px] font-medium text-ds-ink hover:bg-accent-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
            {t('dispatchIntent.reasoningDone')}
          </button>
        </div></> : previewId ? previewFooter : customFooter}
      />
    )
    if (typeof document === 'undefined') return panel
    return createPortal(panel, portalContainer ?? document.body)
  }

  const triggerIcon = needsProviderSetup && !memoryScoped && !offersLocalSetup ? (
    <AlertCircle className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
  ) : selectedProviderGroup ? (
    <ComposerModelSourceIcon
      presetId={selectedProviderGroup.presetSource}
      providerId={selectedProviderGroup.providerId}
      agentId={selectedProviderGroup.agentIconId}
      size={16}
      className="ds-composer-model-trigger-source h-4 w-4 shrink-0 text-ds-faint"
    />
  ) : (
    <Cpu className="ds-composer-model-trigger-glyph h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
  )

  return (
    <div
      ref={pickerRef}
      data-pet-model={taskScoped || needsProviderSetup ? undefined : currentModel}
      data-pet-provider={memoryScoped || needsProviderSetup ? undefined : selectedProviderGroup?.presetSource || composerModelGroups.find((group) => group.providerId === selectedProviderId)?.nativeHarnessId || composerProviderId}
      className={`ds-composer-model-picker ds-no-drag relative flex h-9 items-center ${widthClass}${splitEffort ? ' is-split' : ''} ${
        mode === 'combobox' && stretch ? 'justify-end' : ''
      }`}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={!canOpen}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowUp' || open) return
          event.preventDefault()
          setOpen(true)
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${t('composerModelControls')}: ${controlsTitle}`}
        title={controlsTitle}
        data-composer-model-trigger
        data-composer-connect={offersLocalSetup ? '' : undefined}
        data-reasoning-effort={reasoningEnabled ? currentReasoning : undefined}
        className={`ds-composer-model-trigger${open ? ' is-open' : ''}${needsProviderSetup && !memoryScoped && !offersLocalSetup ? ' is-setup' : ''}`}
      >
        {engineBadgeId ? (
          <span className="ds-composer-model-trigger-avatar" data-composer-engine-badge={engineBadgeId}>
            {triggerIcon}
            <AgentIcon harnessId={engineBadgeId} size={11} className="ds-composer-model-trigger-engine" />
          </span>
        ) : triggerIcon}
        {providerLabel ? (
          <span className="ds-composer-model-trigger-provider">{providerLabel}<span aria-hidden="true"> · </span></span>
        ) : null}
        <span className="ds-composer-model-trigger-model">{shortModelLabel}</span>
        {!splitEffort && (reasoningEnabled || reasoningUnavailable) ? (
          <>
            <span className="ds-composer-model-trigger-dot" aria-hidden="true" />
            <span data-effort-level={reasoningUnavailable ? undefined : currentReasoning}
              data-effort-look={!reasoningUnavailable && currentReasoning === 'kun-ultra' ? 'ultra' : undefined}
              className={`ds-composer-model-trigger-effort${currentReasoning === 'max' ? ' is-maximum' : ''}`}>
              {reasoningTriggerLabel}
            </span>
          </>
        ) : null}
        {activeSpeed === 'ultrafast' ? (
          <span className="ds-composer-model-trigger-effort" data-composer-speed-active="ultrafast">{t('composerSpeedUltrafast')}</span>
        ) : null}
        {fastModeEnabled && (!splitEffort || Boolean(activeSpeedOptions?.length)) ? (
          <Zap className="ds-composer-model-trigger-fast h-3.5 w-3.5 shrink-0 fill-current" strokeWidth={2} aria-hidden="true" />
        ) : null}
        <ChevronDown className="ds-composer-model-trigger-chevron h-3.5 w-3.5 shrink-0" strokeWidth={1.9} />
      </button>
      {splitEffort ? (
        <>
          <span className="ds-composer-model-split-divider" aria-hidden="true" />
          <ComposerEffortQuickControl
            t={t}
            options={reasoningOptions}
            modelLabel={shortModelLabel}
            modelPanelOpen={open}
            onOpenModel={canOpen ? () => { triggerRef.current?.focus({ preventScroll: true }); setOpen(true) } : undefined}
            autoReasoningHint={autoReasoningHint}
            current={currentReasoning}
            locked={!canChangeModel}
            fastState={activeSpeedOptions?.length ? 'hidden' : fastModeState}
            fastEnabled={fastModeEnabled}
            onChange={onComposerReasoningEffortChange}
            onFastToggle={() => onComposerFastModeChange?.(!fastModeEnabled)}
            onOpen={() => setOpen(false)}
          />
        </>
      ) : null}
      {renderPanel()}
    </div>
  )
}
