import { isAntigravityOrchestrator } from '@kun/provider-catalog'
import { resolveModelMetadata } from '../../../../../kun/src/services/model-metadata-resolver.js'
import {
  nativeReasoningHarness,
  TurnReasoningEffortSchema,
  type TurnReasoningEffort,
  type ModelReasoningEffort,
  type ModelProviderModelProfileV1
} from '@shared/app-settings'
import {
  isComposerChatModelId,
  modelProfileSupportsTextChat
} from '@shared/app-settings-provider-core'
import { DEFAULT_COMPOSER_MODEL_IDS } from '@shared/default-composer-models'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { isChatGptSubscriptionGroup } from '../../lib/codex-subscription-speed-catalog'
import { isKunModelProviderGroup } from '../../lib/kun-model-provider-groups'

export type ComposerReasoningEffort = TurnReasoningEffort
const KUN_ULTRA_OPTION = { id: 'kun-ultra', labelKey: 'composerReasoningUltra' } as const
export const REASONING_OPTIONS: Array<{ id: ComposerReasoningEffort; labelKey: string }> = [
  { id: 'auto', labelKey: 'composerReasoningAuto' },
  { id: 'off', labelKey: 'composerReasoningOff' },
  { id: 'low', labelKey: 'composerReasoningLow' },
  { id: 'medium', labelKey: 'composerReasoningMedium' },
  { id: 'high', labelKey: 'composerReasoningHigh' },
  { id: 'xhigh', labelKey: 'composerReasoningXhigh' },
  { id: 'max', labelKey: 'composerReasoningMax' },
  { id: 'persistent', labelKey: 'composerReasoningPersistent' },
  { id: 'ultra', labelKey: 'composerReasoningUltra' },
  { id: 'ultracode', labelKey: 'composerReasoningUltracode' }
]
export const LEGACY_REASONING_EFFORTS: ComposerReasoningEffort[] = ['off', 'low', 'medium', 'high', 'max']

export type FloatingMenuPlacement = {
  left: number
  top: number
  width: number
  maxHeight: number
}

export type FloatingSubmenuPlacement = {
  left: number
  top: number
  width: number
  maxHeight: number
}

export type FloatingReasoningPopoverPlacement = {
  left: number
  top: number
  width: number
}

export type FloatingMenuAnchorRect = Pick<DOMRect, 'bottom' | 'right' | 'top'>
export type FloatingSubmenuAnchorRect = Pick<DOMRect, 'bottom' | 'left' | 'right' | 'top'>
export type FloatingReasoningPopoverAnchorRect = Pick<DOMRect, 'bottom' | 'left' | 'right' | 'top'>

export type ComposerModelMenuGroup = {
  kind?: ModelProviderModelGroup['kind']
  providerId: string
  presetSource?: string
  label: string
  modelIds: string[]
  modelProfiles?: Record<string, ModelProviderModelProfileV1>
  nativeHarnessId?: string
  agentIconId?: string
  modelInfo?: ModelProviderModelGroup['modelInfo']
  extensionProvider?: ModelProviderModelGroup['extensionProvider']
}

export const FLOATING_MENU_MARGIN = 12
export const FLOATING_MENU_GAP = 7
export const FLOATING_MENU_WIDTH = 208
export const FLOATING_MENU_MIN_WIDTH = 176
export const FLOATING_MENU_MIN_HEIGHT = 112
export const FLOATING_MENU_MAX_HEIGHT = 336
export const FLOATING_SUBMENU_GAP = 6
export const FLOATING_SUBMENU_WIDTH = 232
export const FLOATING_SUBMENU_MIN_HEIGHT = 80
export const FLOATING_SUBMENU_MAX_HEIGHT = 320
export const FLOATING_REASONING_POPOVER_WIDTH = 256
export const FLOATING_REASONING_POPOVER_ESTIMATED_HEIGHT = 98
export const FLOATING_REASONING_POPOVER_GAP = 8
export const REASONING_RAIL_THUMB_RADIUS = 18
export const UNGROUPED_MODEL_PROVIDER_ID = '__composer_models__'
export const REASONING_RAIL_ORDER: ComposerReasoningEffort[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent', 'ultra', 'ultracode', 'kun-ultra', 'auto']
export const DEFAULT_COMPOSER_MODEL_KEYS = new Set(
  DEFAULT_COMPOSER_MODEL_IDS.map((id) => normalizeModelCapabilityKey(id))
)

export function buildComposerModelMenuGroups({
  composerModelGroups,
  modelOptions,
  ungroupedLabel
}: {
  composerModelGroups: readonly ModelProviderModelGroup[]
  modelOptions: readonly string[]
  ungroupedLabel: string
}): ComposerModelMenuGroup[] {
  const configuredModelKeys = new Set<string>()
  const groups = composerModelGroups
    .map((group) => {
      const seenInProvider = new Set<string>()
      const ids = group.modelIds
        .map((id) => id.trim())
        .filter((id) => {
          const key = normalizeModelCapabilityKey(id)
          if (!key || seenInProvider.has(key)) return false
          if (!composerMenuSupportsModel(group, id)) return false
          markModelSeen(seenInProvider, group, id)
          markModelSeen(configuredModelKeys, group, id)
          return true
        })
      return {
        ...group,
        label: group.label.trim() || group.providerId,
        modelIds: ids,
        modelProfiles: group.modelProfiles
      }
    })
    .filter((group) => group.modelIds.length > 0)

  const ungrouped: string[] = []
  const seenUngrouped = new Set<string>()
  for (const rawId of modelOptions) {
    const id = rawId.trim()
    const key = normalizeModelCapabilityKey(id)
    if (!key || configuredModelKeys.has(key) || seenUngrouped.has(key) || !isComposerChatModelId(id)) continue
    seenUngrouped.add(key)
    ungrouped.push(id)
  }

  if (ungrouped.length > 0) {
    groups.push({
      providerId: UNGROUPED_MODEL_PROVIDER_ID,
      label: ungroupedLabel,
      modelIds: ungrouped,
      modelProfiles: {}
    })
  }
  return groups
}

export function buildComposerModelOptions(composerPickList: readonly string[]): string[] {
  const ordered = new Set<string>()
  for (const id of composerPickList) {
    const normalized = id.trim()
    if (normalized) ordered.add(normalized)
  }
  return [...ordered]
}

export function filterComposerModelIds(
  modelIds: readonly string[],
  query: string,
  modelInfo?: ComposerModelMenuGroup['modelInfo']
): string[] {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return [...modelIds]
  return modelIds.filter((id) => `${id} ${modelInfo?.[id]?.displayName ?? ''}`.toLowerCase().includes(normalizedQuery))
}

export function shouldShowProviderSetupPrompt(groups: readonly ComposerModelMenuGroup[]): boolean {
  const hasConfiguredProviderModels = groups.some((group) =>
    group.providerId !== UNGROUPED_MODEL_PROVIDER_ID
  )
  if (hasConfiguredProviderModels) return false
  const ungroupedModels = groups.flatMap((group) =>
    group.providerId === UNGROUPED_MODEL_PROVIDER_ID ? group.modelIds : []
  )
  return ungroupedModels.every((id) =>
    DEFAULT_COMPOSER_MODEL_KEYS.has(normalizeModelCapabilityKey(id))
  )
}

export function normalizeComposerReasoningEffort(
  value: string | undefined,
  profile?: Pick<ModelProviderModelProfileV1, 'reasoning' | 'supportsReasoning' | 'metadata' | 'evidence'>
): ModelReasoningEffort {
  const normalized = normalizeComposerReasoningEffortValue(value)
  const effective = profile ? resolveModelMetadata(profile) : undefined
  if (effective?.supportsReasoning === false) return 'off'
  if (!effective?.reasoning) return 'auto'
  return effective.reasoning.supportedEfforts.find((effort) => effort === normalized) ?? effective.reasoning.defaultEffort
}

export function normalizeComposerReasoningEffortValue(
  value: string | undefined
): ComposerReasoningEffort | undefined {
  const normalized = value?.trim().toLowerCase()
  return TurnReasoningEffortSchema.safeParse(normalized).data
}

export function composerReasoningEffortRequestValue(
  value: ComposerReasoningEffort
): string | undefined {
  return value
}

export function composerReasoningEffortHasEnergyMotion(
  effort: ComposerReasoningEffort
): boolean {
  return effort === 'high' || effort === 'max' || effort === 'auto'
}

export function orderComposerReasoningRailEfforts(
  efforts: readonly ComposerReasoningEffort[]
): ComposerReasoningEffort[] {
  const supported = new Set(efforts)
  return REASONING_RAIL_ORDER.filter((effort) => supported.has(effort))
}

export function composerReasoningRailPosition(
  efforts: readonly ComposerReasoningEffort[],
  current: ComposerReasoningEffort
): number {
  if (efforts.length === 0) return 0
  if (efforts.length === 1) return efforts[0] === 'auto' ? 1 : 0
  const index = Math.max(0, efforts.indexOf(current))
  return index / (efforts.length - 1)
}

export function composerReasoningEffortForRailPosition(
  efforts: readonly ComposerReasoningEffort[],
  position: number
): ComposerReasoningEffort | undefined {
  if (efforts.length === 0) return undefined
  const normalized = Math.min(1, Math.max(0, Number.isFinite(position) ? position : 0))
  const index = efforts.length === 1 ? 0 : Math.round(normalized * (efforts.length - 1))
  return efforts[index]
}

export function composerReasoningRailPointerPosition(
  clientX: number,
  railLeft: number,
  railWidth: number
): number {
  const usableWidth = railWidth - REASONING_RAIL_THUMB_RADIUS * 2
  if (!Number.isFinite(clientX) || !Number.isFinite(railLeft) || usableWidth <= 0) return 0
  return Math.min(1, Math.max(
    0,
    (clientX - railLeft - REASONING_RAIL_THUMB_RADIUS) / usableWidth
  ))
}

export function composerReasoningEffortForRailKey(
  efforts: readonly ComposerReasoningEffort[],
  current: ComposerReasoningEffort,
  key: string
): ComposerReasoningEffort | undefined {
  if (efforts.length === 0) return undefined
  const currentIndex = Math.max(0, efforts.indexOf(current))
  const lastIndex = efforts.length - 1
  if (key === 'ArrowLeft') return efforts[Math.max(0, currentIndex - 1)]
  if (key === 'ArrowRight') return efforts[Math.min(lastIndex, currentIndex + 1)]
  if (key === 'Home') return efforts[0]
  if (key === 'End') return efforts[lastIndex]
  return undefined
}

export function calculateFloatingMenuPlacement({
  anchorRect,
  menuHeight,
  viewportHeight,
  viewportWidth,
  preferredWidth = FLOATING_MENU_WIDTH,
  maximumHeight = FLOATING_MENU_MAX_HEIGHT,
  coordinateScale = 1
}: {
  anchorRect: FloatingMenuAnchorRect
  menuHeight: number
  viewportHeight: number
  viewportWidth: number
  preferredWidth?: number
  maximumHeight?: number
  coordinateScale?: number
}): FloatingMenuPlacement {
  const scale = Number.isFinite(coordinateScale) && coordinateScale > 0 ? coordinateScale : 1
  const normalizedAnchorRect = {
    bottom: anchorRect.bottom / scale,
    right: anchorRect.right / scale,
    top: anchorRect.top / scale
  }
  const normalizedViewportHeight = viewportHeight / scale
  const normalizedViewportWidth = viewportWidth / scale
  const viewportMaxWidth = Math.max(
    FLOATING_MENU_MIN_WIDTH,
    normalizedViewportWidth - FLOATING_MENU_MARGIN * 2
  )
  const width = Math.min(preferredWidth, viewportMaxWidth)
  const left = clamp(
    normalizedAnchorRect.right - width,
    FLOATING_MENU_MARGIN,
    normalizedViewportWidth - FLOATING_MENU_MARGIN - width
  )
  const contentHeight = Math.max(menuHeight, FLOATING_MENU_MIN_HEIGHT)
  const spaceAbove = Math.max(0, normalizedAnchorRect.top - FLOATING_MENU_MARGIN - FLOATING_MENU_GAP)
  const spaceBelow = Math.max(
    0,
    normalizedViewportHeight - normalizedAnchorRect.bottom - FLOATING_MENU_MARGIN - FLOATING_MENU_GAP
  )
  const targetHeight = Math.min(contentHeight, maximumHeight)
  const openAbove = spaceAbove >= targetHeight || spaceAbove >= spaceBelow
  const availableHeight = Math.max(openAbove ? spaceAbove : spaceBelow, FLOATING_MENU_MIN_HEIGHT)
  const maxHeight = Math.min(maximumHeight, availableHeight)
  const visibleHeight = Math.min(contentHeight, maxHeight)
  const preferredTop = openAbove
    ? normalizedAnchorRect.top - FLOATING_MENU_GAP - visibleHeight
    : normalizedAnchorRect.bottom + FLOATING_MENU_GAP
  const top = clamp(
    preferredTop,
    FLOATING_MENU_MARGIN,
    Math.max(FLOATING_MENU_MARGIN, normalizedViewportHeight - FLOATING_MENU_MARGIN - visibleHeight)
  )

  return { left, top, width, maxHeight }
}

export function calculateFloatingReasoningPopoverPlacement({
  anchorRect,
  popoverHeight,
  viewportHeight,
  viewportWidth,
  coordinateScale = 1
}: {
  anchorRect: FloatingReasoningPopoverAnchorRect
  popoverHeight: number
  viewportHeight: number
  viewportWidth: number
  coordinateScale?: number
}): FloatingReasoningPopoverPlacement {
  const scale = Number.isFinite(coordinateScale) && coordinateScale > 0 ? coordinateScale : 1
  const normalizedAnchorRect = {
    bottom: anchorRect.bottom / scale,
    left: anchorRect.left / scale,
    right: anchorRect.right / scale,
    top: anchorRect.top / scale
  }
  const normalizedViewportHeight = viewportHeight / scale
  const normalizedViewportWidth = viewportWidth / scale
  const width = Math.min(
    FLOATING_REASONING_POPOVER_WIDTH,
    Math.max(FLOATING_MENU_MIN_WIDTH, normalizedViewportWidth - FLOATING_MENU_MARGIN * 2)
  )
  const height = Math.max(0, popoverHeight)
  const spaceAbove = Math.max(
    0,
    normalizedAnchorRect.top - FLOATING_MENU_MARGIN - FLOATING_REASONING_POPOVER_GAP
  )
  const spaceBelow = Math.max(
    0,
    normalizedViewportHeight - normalizedAnchorRect.bottom - FLOATING_MENU_MARGIN - FLOATING_REASONING_POPOVER_GAP
  )
  const openAbove = spaceAbove >= height || spaceAbove >= spaceBelow
  const preferredTop = openAbove
    ? normalizedAnchorRect.top - FLOATING_REASONING_POPOVER_GAP - height
    : normalizedAnchorRect.bottom + FLOATING_REASONING_POPOVER_GAP
  const top = clamp(
    preferredTop,
    FLOATING_MENU_MARGIN,
    Math.max(FLOATING_MENU_MARGIN, normalizedViewportHeight - FLOATING_MENU_MARGIN - height)
  )
  const left = clamp(
    (normalizedAnchorRect.left + normalizedAnchorRect.right - width) / 2,
    FLOATING_MENU_MARGIN,
    normalizedViewportWidth - FLOATING_MENU_MARGIN - width
  )
  return { left, top, width }
}

export function calculateFloatingSubmenuPlacement({
  anchorRect,
  submenuHeight,
  viewportHeight,
  viewportWidth,
  coordinateScale = 1,
  preferredWidth = FLOATING_SUBMENU_WIDTH,
  maximumHeight = FLOATING_SUBMENU_MAX_HEIGHT
}: {
  anchorRect: FloatingSubmenuAnchorRect
  submenuHeight: number
  viewportHeight: number
  viewportWidth: number
  coordinateScale?: number
  preferredWidth?: number
  maximumHeight?: number
}): FloatingSubmenuPlacement {
  const scale = Number.isFinite(coordinateScale) && coordinateScale > 0 ? coordinateScale : 1
  const normalizedAnchorRect = {
    bottom: anchorRect.bottom / scale,
    left: anchorRect.left / scale,
    right: anchorRect.right / scale,
    top: anchorRect.top / scale
  }
  const normalizedViewportHeight = viewportHeight / scale
  const normalizedViewportWidth = viewportWidth / scale
  const viewportMaxWidth = Math.max(
    FLOATING_MENU_MIN_WIDTH,
    normalizedViewportWidth - FLOATING_MENU_MARGIN * 2
  )
  const width = Math.min(preferredWidth, viewportMaxWidth)
  const spaceRight = normalizedViewportWidth - normalizedAnchorRect.right - FLOATING_MENU_MARGIN
  const spaceLeft = normalizedAnchorRect.left - FLOATING_MENU_MARGIN
  const openRight = spaceRight >= width + FLOATING_SUBMENU_GAP || spaceRight >= spaceLeft
  const preferredLeft = openRight
    ? normalizedAnchorRect.right + FLOATING_SUBMENU_GAP
    : normalizedAnchorRect.left - width - FLOATING_SUBMENU_GAP
  const left = clamp(
    preferredLeft,
    FLOATING_MENU_MARGIN,
    normalizedViewportWidth - FLOATING_MENU_MARGIN - width
  )
  const contentHeight = Math.max(submenuHeight, FLOATING_SUBMENU_MIN_HEIGHT)
  const maxHeight = Math.min(
    maximumHeight,
    Math.max(FLOATING_SUBMENU_MIN_HEIGHT, normalizedViewportHeight - FLOATING_MENU_MARGIN * 2)
  )
  const visibleHeight = Math.min(contentHeight, maxHeight)
  const preferredTop = normalizedAnchorRect.top - 8
  const top = clamp(
    preferredTop,
    FLOATING_MENU_MARGIN,
    Math.max(FLOATING_MENU_MARGIN, normalizedViewportHeight - FLOATING_MENU_MARGIN - visibleHeight)
  )

  return { left, top, width, maxHeight }
}

export function currentBodyZoom(): number {
  if (typeof window === 'undefined') return 1
  const zoom = window.getComputedStyle(document.body).zoom
  const parsed = Number.parseFloat(zoom)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
}

export function reasoningLabelKey(value: ComposerReasoningEffort): string {
  if (value === KUN_ULTRA_OPTION.id) return KUN_ULTRA_OPTION.labelKey
  return REASONING_OPTIONS.find((option) => option.id === value)?.labelKey ?? 'composerReasoningMax'
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function fullModelLabel(model: string, autoLabel: string): string {
  const trimmed = model.trim()
  if (!trimmed || trimmed.toLowerCase() === 'auto') return autoLabel
  return trimmed
}

/** Strip a leading REST `models/` prefix for composer display unless it collides with a sibling id. */
export function composerModelDisplayName(
  modelId: string,
  displayName?: string,
  siblingModelIds?: readonly string[]
): string {
  const trimmed = modelId.trim()
  const named = displayName?.trim()
  if (named && !modelIdsMatch(named, trimmed)) return named
  const stripped = trimmed.replace(/^models\/(?=\S)/iu, '')
  if (stripped === trimmed) return named || trimmed
  const key = normalizeModelCapabilityKey(stripped)
  const collides = siblingModelIds?.some(
    (candidate) => !modelIdsMatch(candidate, trimmed) && normalizeModelCapabilityKey(candidate) === key
  )
  return collides ? (named || trimmed) : stripped
}

export function normalizeModelCapabilityKey(modelId: string): string {
  return modelId.trim().toLowerCase()
}

export function modelIdsMatch(a: string, b: string): boolean {
  const left = normalizeModelCapabilityKey(a)
  return Boolean(left) && left === normalizeModelCapabilityKey(b)
}

export function composerModelMenuItemSelected(input: {
  groupProviderId: string
  selectedProviderId: string | null
  currentModel: string
  modelId: string
}): boolean {
  return (
    Boolean(input.selectedProviderId) &&
    input.groupProviderId === input.selectedProviderId &&
    modelIdsMatch(input.currentModel, input.modelId)
  )
}

export function markModelSeen(
  seen: Set<string>,
  group: Pick<ComposerModelMenuGroup, 'modelProfiles'>,
  modelId: string
): void {
  for (const id of [modelId, ...(modelProfileForModel(group, modelId)?.aliases ?? [])]) {
    const key = normalizeModelCapabilityKey(id)
    if (key) seen.add(key)
  }
}

export function modelProfileForModel(
  group: Pick<ComposerModelMenuGroup, 'modelProfiles'> | null | undefined,
  modelId: string
): ModelProviderModelProfileV1 | undefined {
  if (!group) return undefined
  const key = normalizeModelCapabilityKey(modelId)
  if (!key) return undefined
  const profiles = group.modelProfiles ?? {}
  const direct = profiles[key] ?? profiles[modelId.trim()]
  const profile = direct ?? Object.values(profiles).find((candidate) =>
    candidate.aliases?.some((alias) => normalizeModelCapabilityKey(alias) === key)
  )
  return profile ? resolveModelMetadata(profile) : undefined
}

export function modelProfileForSelection(
  groups: readonly ComposerModelMenuGroup[],
  modelId: string,
  providerId?: string | null
): ModelProviderModelProfileV1 | undefined {
  const selectedGroup = providerId
    ? groups.find((group) => group.providerId === providerId)
    : null
  // A selected connection with unknown metadata cannot borrow another account's limits.
  if (providerId) return modelProfileForModel(selectedGroup, modelId)
  for (const group of groups) {
    if (!group.modelIds.some((id) => modelIdsMatch(id, modelId))) continue
    const profile = modelProfileForModel(group, modelId)
    if (profile) return profile
  }
  for (const group of groups) {
    const profile = modelProfileForModel(group, modelId)
    if (profile) return profile
  }
  return undefined
}

/**
 * Levels an external Agent model accepts, in Kun's vocabulary, led by `auto`
 * (leave the level to the Agent). `undefined` when the Agent did not describe
 * the model; Devin uses its own per-model details lookup instead.
 */
export function nativeReasoningChoices(
  model: { reasoningEfforts?: readonly string[] } | undefined,
  harnessId?: string
): ComposerReasoningEffort[] | undefined {
  const efforts = model?.reasoningEfforts
  if (!efforts) return undefined
  if (harnessId === 'codex' || harnessId === 'claude-code') {
    return reportedReasoningChoices(efforts, harnessId)
  }
  const levels = LEGACY_REASONING_EFFORTS.filter((effort) => efforts.includes(effort))
  return levels.length ? ['auto', ...levels] : []
}

/**
 * Codex and Claude Code use their native default until the catalog reports levels.
 * Other agents retain the legacy fallback when their probe describes only the
 * selected model. A known empty list hides the control.
 */
export function agentModelReasoningChoices(
  model: { reasoningEfforts?: readonly string[] } | undefined,
  harnessId?: string
): ComposerReasoningEffort[] {
  return nativeReasoningChoices(model, harnessId) ??
    (harnessId === 'claude-code' || harnessId === 'codex' ? ['auto'] : ['auto', ...LEGACY_REASONING_EFFORTS])
}

export function reasoningOptionsForModel(
  profile: Pick<ModelProviderModelProfileV1, 'reasoning' | 'supportsReasoning' | 'metadata' | 'evidence'> | undefined,
  group?: Partial<Pick<ComposerModelMenuGroup, 'providerId' | 'presetSource' | 'nativeHarnessId'>>
): Array<{ id: ModelReasoningEffort; labelKey: string }> {
  const effective = profile ? resolveModelMetadata(profile) : undefined
  const supported: ModelReasoningEffort[] = effective?.supportsReasoning === false ? ['off'] : effective?.reasoning?.supportedEfforts ?? ['auto']
  return supported
    .filter((effort) => effort !== 'persistent' || isChatGptSubscriptionGroup(group))
    .map((effort) => REASONING_OPTIONS.find((option) => option.id === effort))
    .filter((option): option is { id: ModelReasoningEffort; labelKey: string } => Boolean(option))
}

export type ComposerReasoningSelection = {
  options: typeof REASONING_OPTIONS
  current: ComposerReasoningEffort
  availability: 'supported' | 'unsupported' | 'unknown'
}

/** Hide fixed native budgets even when restoring a catalog saved by an older Kun. */
export function reportedReasoningChoices(levels: readonly string[] | undefined, harnessId?: string): ComposerReasoningEffort[] {
  const choices = REASONING_OPTIONS.filter(({ id }) => {
    if (id === 'persistent') return harnessId === 'codex' && levels?.includes(id)
    const native = nativeReasoningHarness(id)
    return id !== 'auto' && levels?.includes(id) && (!native || native === harnessId)
  }).map(({ id }) => id)
  return choices.length ? ['auto', ...choices] : []
}

export function isManagedAntigravityBudget(group: Pick<ComposerModelMenuGroup, 'kind' | 'nativeHarnessId'> | undefined, model: string): boolean {
  return (group?.nativeHarnessId === 'antigravity' || group?.kind === 'antigravity-cli') && isAntigravityOrchestrator(model)
}

/** One model/connection owns its levels; task cards never invent unreported controls. */
export function resolveComposerReasoningSelection(input: {
  groups: readonly ComposerModelMenuGroup[]
  harnessId?: string
  model: string
  providerId?: string | null
  effort?: string
  allowedEfforts?: readonly ComposerReasoningEffort[]
  requireReportedLevels?: boolean
}): ComposerReasoningSelection {
  const group = input.groups.find((entry) => entry.providerId === input.providerId) ??
    ((!input.model || input.model === 'default') && input.groups.length === 1 && input.groups[0]?.nativeHarnessId ? input.groups[0] : undefined)
  const nativeHarnessId = group?.nativeHarnessId
  const kunUltraAvailable = input.harnessId === 'kun' && group !== undefined && !nativeHarnessId && isKunModelProviderGroup(group) &&
    (!input.allowedEfforts || input.allowedEfforts.includes(KUN_ULTRA_OPTION.id))
  const effectiveModel = (!input.model || input.model === 'default') && nativeHarnessId
    ? Object.values(group?.modelInfo ?? {}).find((entry) => entry?.isDefault)?.id ?? group?.modelIds[0] ?? input.model
    : input.model
  if (isManagedAntigravityBudget(group, effectiveModel)) return { options: [], current: 'auto', availability: 'unsupported' }
  const profile = modelProfileForSelection(input.groups, effectiveModel, group?.providerId ?? input.providerId)
  const nativeModel = nativeHarnessId ? group.modelInfo?.[effectiveModel] : undefined
  const declared = nativeHarnessId ? nativeModel?.reasoningEfforts : profile?.reasoning?.supportedEfforts
  const availability = (!nativeHarnessId && profile?.supportsReasoning === false) || declared?.length === 0 ? 'unsupported'
    : declared ? 'supported' : 'unknown'
  const reportedOnly = nativeHarnessId === 'antigravity' || (input.requireReportedLevels && declared !== undefined)
  const nativeChoices = !nativeHarnessId || nativeHarnessId === 'devin' ? undefined
    : reportedOnly ? reportedReasoningChoices(declared, nativeHarnessId) : agentModelReasoningChoices(nativeModel, nativeHarnessId)
  const adapterChoices = nativeChoices !== undefined || (nativeHarnessId === 'devin' && nativeModel?.reasoningEfforts !== undefined) ||
    (!profile?.reasoning && profile?.supportsReasoning !== false && input.allowedEfforts !== undefined)
  const candidates = adapterChoices ? REASONING_OPTIONS : reasoningOptionsForModel(profile, group)
  const options = input.requireReportedLevels && availability !== 'supported' ? [] : candidates.filter(({ id }) => {
    if (id === 'persistent' && (!declared?.includes(id) || (nativeHarnessId !== 'codex' && !isChatGptSubscriptionGroup(group)))) return false
    if (nativeReasoningHarness(id) && !nativeChoices?.includes(id)) return false
    return (!input.allowedEfforts || input.allowedEfforts.includes(id)) && (!nativeChoices || nativeChoices.includes(id)) &&
      (nativeHarnessId !== 'devin' || nativeModel?.reasoningEfforts?.includes(id))
  })
    .map((option) => option.id === 'max' && (kunUltraAvailable || nativeHarnessId === 'codex' || nativeHarnessId === 'claude-code')
      ? { ...option, labelKey: 'composerReasoningNativeMax' } : option)
  if (kunUltraAvailable) {
    if (!options.length) options.push({ id: 'auto', labelKey: 'composerReasoningAuto' })
    options.push(KUN_ULTRA_OPTION)
    if (input.effort === KUN_ULTRA_OPTION.id) return { options, current: KUN_ULTRA_OPTION.id, availability: 'supported' }
  }
  const normalized = adapterChoices ? normalizeComposerReasoningEffortValue(input.effort) ?? 'auto'
    : normalizeComposerReasoningEffort(input.effort, profile)
  const current = options.some((option) => option.id === normalized) ? normalized
    : options.find((option) => option.id === nativeModel?.defaultReasoningEffort)?.id ?? options[0]?.id ??
      (normalized === 'persistent' || nativeReasoningHarness(normalized) ? 'auto' : normalized)
  return { options, current, availability: kunUltraAvailable ? 'supported' : options.length === 0 && availability === 'supported' ? 'unsupported' : availability }
}

export function composerMenuSupportsModel(
  group: Pick<ComposerModelMenuGroup, 'modelProfiles'>,
  modelId: string
): boolean {
  if (!isComposerChatModelId(modelId)) return false
  return modelProfileSupportsTextChat(modelProfileForModel(group, modelId))
}
