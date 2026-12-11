import {
  BUILTIN_RIGHT_PANEL_IDS,
  isRightPanelContributionId,
  isWorkerSessionTabId,
  normalizeStoredRightPanelId,
  type RightPanelContributionId,
  type RightPanelMode
} from '../../extensions/contribution-ids'

export const CODE_RIGHT_TABS_STATE_VERSION = 1 as const

export type CodeRightTabsState = {
  version: typeof CODE_RIGHT_TABS_STATE_VERSION
  tabs: RightPanelContributionId[]
  activeId: RightPanelContributionId | null
  expanded: boolean
  /** The last saved tab was retired; ignore stale per-thread auto-expansion until another tool opens. */
  retiredWardrobeOnly?: true
}

/** Older ADE review links now open the existing Code changes surface. */
function codeTabTarget(id: RightPanelContributionId): RightPanelContributionId {
  return id === BUILTIN_RIGHT_PANEL_IDS.review ? BUILTIN_RIGHT_PANEL_IDS.changes : id
}

function isCodeRightTabContributionId(value: unknown): value is RightPanelContributionId {
  return isRightPanelContributionId(value) &&
    value !== BUILTIN_RIGHT_PANEL_IDS.sddAi &&
    value !== BUILTIN_RIGHT_PANEL_IDS.terminal &&
    value !== BUILTIN_RIGHT_PANEL_IDS.colab
}

export type StoredCodeRightTabsRegistry = {
  version: typeof CODE_RIGHT_TABS_STATE_VERSION
  workspaces: Record<string, CodeRightTabsState>
}

export function emptyCodeRightTabsState(): CodeRightTabsState {
  return {
    version: CODE_RIGHT_TABS_STATE_VERSION,
    tabs: [],
    activeId: null,
    expanded: false
  }
}

// Worker conversation tabs belong to one manager thread's team and reopen
// from Collaboration, so a restored layout does not bring them back.
function uniqueValidTabs(value: unknown): RightPanelContributionId[] {
  if (!Array.isArray(value)) return []
  const tabs: RightPanelContributionId[] = []
  for (const candidate of value) {
    if (!isCodeRightTabContributionId(candidate) || isWorkerSessionTabId(candidate)) continue
    const target = codeTabTarget(candidate)
    if (!tabs.includes(target)) tabs.push(target)
  }
  return tabs
}

export function normalizeCodeRightTabsState(
  value: unknown,
  legacyMode: RightPanelMode = null
): CodeRightTabsState {
  if (!value || typeof value !== 'object') {
    return migrateLegacyRightPanelMode(legacyMode)
  }
  const source = value as Partial<CodeRightTabsState>
  if (source.version !== CODE_RIGHT_TABS_STATE_VERSION) {
    return migrateLegacyRightPanelMode(legacyMode)
  }
  const tabs = uniqueValidTabs(source.tabs)
  if (!tabs.length && !isCodeRightTabContributionId(BUILTIN_RIGHT_PANEL_IDS.wardrobe) &&
      (source.retiredWardrobeOnly === true || (Array.isArray(source.tabs) && source.tabs.includes(BUILTIN_RIGHT_PANEL_IDS.wardrobe)))) {
    return retiredWardrobeTabsState()
  }
  const target = isCodeRightTabContributionId(source.activeId) ? codeTabTarget(source.activeId) : null
  const activeId = target && tabs.includes(target)
    ? target
    : tabs[0] ?? null
  return {
    version: CODE_RIGHT_TABS_STATE_VERSION,
    tabs,
    activeId,
    expanded: source.expanded === true
  }
}

function retiredWardrobeTabsState(): CodeRightTabsState {
  return { ...emptyCodeRightTabsState(), retiredWardrobeOnly: true }
}

export function migrateLegacyRightPanelMode(mode: unknown): CodeRightTabsState {
  if ((mode === 'wardrobe' || mode === BUILTIN_RIGHT_PANEL_IDS.wardrobe) && !isCodeRightTabContributionId(BUILTIN_RIGHT_PANEL_IDS.wardrobe)) {
    return retiredWardrobeTabsState()
  }
  const legacy = normalizeStoredRightPanelId(mode)
  if (!isCodeRightTabContributionId(legacy)) return emptyCodeRightTabsState()
  const normalized = codeTabTarget(legacy)
  return {
    version: CODE_RIGHT_TABS_STATE_VERSION,
    tabs: [normalized],
    activeId: normalized,
    expanded: true
  }
}

export function openCodeRightTab(
  state: CodeRightTabsState,
  id: RightPanelContributionId
): CodeRightTabsState {
  if (!isCodeRightTabContributionId(id)) return state
  id = codeTabTarget(id)
  return {
    version: CODE_RIGHT_TABS_STATE_VERSION,
    tabs: state.tabs.includes(id) ? state.tabs : [...state.tabs, id],
    activeId: id,
    expanded: true
  }
}

export function activateCodeRightTab(
  state: CodeRightTabsState,
  id: RightPanelContributionId
): CodeRightTabsState {
  id = codeTabTarget(id)
  return state.tabs.includes(id) ? openCodeRightTab(state, id) : state
}

export function closeCodeRightTab(
  state: CodeRightTabsState,
  id: RightPanelContributionId
): CodeRightTabsState {
  id = codeTabTarget(id)
  const closingIndex = state.tabs.indexOf(id)
  if (closingIndex < 0) return state
  const tabs = state.tabs.filter((tab) => tab !== id)
  if (tabs.length === 0) return emptyCodeRightTabsState()
  const activeId = state.activeId === id
    ? tabs[closingIndex] ?? tabs[closingIndex - 1] ?? tabs[0]
    : state.activeId && tabs.includes(state.activeId)
      ? state.activeId
      : tabs[0]
  return {
    version: CODE_RIGHT_TABS_STATE_VERSION,
    tabs,
    activeId,
    expanded: state.expanded
  }
}

export function collapseCodeRightTabs(state: CodeRightTabsState): CodeRightTabsState {
  if (!state.expanded) return state
  return { ...state, expanded: false }
}

export function expandCodeRightTabs(state: CodeRightTabsState): CodeRightTabsState {
  if (state.expanded) return state
  return { version: state.version, tabs: state.tabs, expanded: true, activeId: state.activeId ?? state.tabs[0] ?? null }
}

export function retainCodeRightTabs(
  state: CodeRightTabsState,
  allowed: ReadonlySet<RightPanelContributionId>
): CodeRightTabsState {
  let next = state
  for (const id of state.tabs) {
    if (!allowed.has(id)) next = closeCodeRightTab(next, id)
  }
  return next
}

export function codeRightTabsForGraphVisibility(
  state: CodeRightTabsState,
  graphEnabled: boolean
): CodeRightTabsState {
  return graphEnabled
    ? state
    : closeCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.graph)
}

export function normalizeStoredCodeRightTabsRegistry(value: unknown): StoredCodeRightTabsRegistry {
  if (!value || typeof value !== 'object') {
    return { version: CODE_RIGHT_TABS_STATE_VERSION, workspaces: {} }
  }
  const source = value as Partial<StoredCodeRightTabsRegistry>
  if (source.version !== CODE_RIGHT_TABS_STATE_VERSION || !source.workspaces || typeof source.workspaces !== 'object') {
    return { version: CODE_RIGHT_TABS_STATE_VERSION, workspaces: {} }
  }
  const workspaces: Record<string, CodeRightTabsState> = {}
  for (const [scope, state] of Object.entries(source.workspaces)) {
    if (!scope) continue
    workspaces[scope] = normalizeCodeRightTabsState(state)
  }
  return { version: CODE_RIGHT_TABS_STATE_VERSION, workspaces }
}
