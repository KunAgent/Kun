import { describe, expect, it } from 'vitest'
import { BUILTIN_RIGHT_PANEL_IDS, workerSessionTabId } from '../../extensions/contribution-ids'
import {
  activateCodeRightTab,
  closeCodeRightTab,
  codeRightTabsForGraphVisibility,
  collapseCodeRightTabs,
  emptyCodeRightTabsState,
  expandCodeRightTabs,
  migrateLegacyRightPanelMode,
  normalizeCodeRightTabsState,
  normalizeStoredCodeRightTabsRegistry,
  openCodeRightTab,
  retainCodeRightTabs
} from './code-right-tabs-state'

describe('code right tab state', () => {
  it('drops a saved desktop wardrobe tab without losing other tabs or leaving an empty panel open', () => {
    const { wardrobe, files, browser } = BUILTIN_RIGHT_PANEL_IDS
    const state = { version: 1, activeId: wardrobe, expanded: true }
    expect(normalizeCodeRightTabsState({ ...state, tabs: [wardrobe, files, browser] }))
      .toEqual({ ...state, tabs: [files, browser], activeId: files })
    const retired = { ...emptyCodeRightTabsState(), retiredWardrobeOnly: true }
    expect(normalizeCodeRightTabsState({ ...state, tabs: [wardrobe] })).toEqual(retired)
    expect(normalizeCodeRightTabsState(retired)).toEqual(retired)
    expect(migrateLegacyRightPanelMode('wardrobe')).toEqual(retired)
    expect(openCodeRightTab(emptyCodeRightTabsState(), wardrobe)).toEqual(emptyCodeRightTabsState())
  })
  it('merges old ADE review tabs into the existing changes tab', () => {
    const state = normalizeCodeRightTabsState({
      version: 1,
      tabs: [BUILTIN_RIGHT_PANEL_IDS.changes, BUILTIN_RIGHT_PANEL_IDS.review],
      activeId: BUILTIN_RIGHT_PANEL_IDS.review,
      expanded: true
    })
    expect(state.tabs).toEqual([BUILTIN_RIGHT_PANEL_IDS.changes])
    expect(state.activeId).toBe(BUILTIN_RIGHT_PANEL_IDS.changes)
    expect(openCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.review).tabs).toEqual(state.tabs)
    expect(migrateLegacyRightPanelMode(BUILTIN_RIGHT_PANEL_IDS.review).activeId)
      .toBe(BUILTIN_RIGHT_PANEL_IDS.changes)
  })
  it('opens singleton tools and activates an existing tab without duplication', () => {
    const withFiles = openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.files)
    const withSubagents = openCodeRightTab(withFiles, BUILTIN_RIGHT_PANEL_IDS.subagents)
    const reopenedFiles = openCodeRightTab(withSubagents, BUILTIN_RIGHT_PANEL_IDS.files)

    expect(reopenedFiles.tabs).toEqual([
      BUILTIN_RIGHT_PANEL_IDS.files,
      BUILTIN_RIGHT_PANEL_IDS.subagents
    ])
    expect(reopenedFiles.activeId).toBe(BUILTIN_RIGHT_PANEL_IDS.files)
    expect(reopenedFiles.expanded).toBe(true)
  })

  it('selects the right neighbor, then left neighbor, when closing tabs', () => {
    let state = emptyCodeRightTabsState()
    state = openCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.files)
    state = openCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.browser)
    state = openCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.subagents)
    state = activateCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.browser)

    state = closeCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.browser)
    expect(state.activeId).toBe(BUILTIN_RIGHT_PANEL_IDS.subagents)
    state = closeCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.subagents)
    expect(state.activeId).toBe(BUILTIN_RIGHT_PANEL_IDS.files)
    state = closeCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.files)
    expect(state).toEqual(emptyCodeRightTabsState())
  })

  it('collapses without discarding tabs and expands the retained selection', () => {
    const opened = openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.browser)
    const collapsed = collapseCodeRightTabs(opened)
    expect(collapsed.tabs).toEqual([BUILTIN_RIGHT_PANEL_IDS.browser])
    expect(collapsed.expanded).toBe(false)
    expect(expandCodeRightTabs(collapsed)).toEqual(opened)
  })

  it('expands an empty workspace without selecting a default tool', () => {
    const expanded = expandCodeRightTabs(emptyCodeRightTabsState())

    expect(expanded).toEqual({
      version: 1,
      tabs: [],
      activeId: null,
      expanded: true
    })
    expect(normalizeCodeRightTabsState(expanded)).toEqual(expanded)
  })

  it('migrates legacy short and fully qualified modes', () => {
    expect(migrateLegacyRightPanelMode('browser')).toMatchObject({
      tabs: [BUILTIN_RIGHT_PANEL_IDS.browser],
      activeId: BUILTIN_RIGHT_PANEL_IDS.browser,
      expanded: true
    })
    expect(migrateLegacyRightPanelMode(BUILTIN_RIGHT_PANEL_IDS.files).tabs).toEqual([
      BUILTIN_RIGHT_PANEL_IDS.files
    ])
    expect(migrateLegacyRightPanelMode('provider-quotas')).toMatchObject({
      tabs: [BUILTIN_RIGHT_PANEL_IDS.providerQuotas],
      activeId: BUILTIN_RIGHT_PANEL_IDS.providerQuotas,
      expanded: true
    })
    expect(migrateLegacyRightPanelMode('removed-mode')).toEqual(emptyCodeRightTabsState())
    expect(migrateLegacyRightPanelMode('sdd-ai')).toEqual(emptyCodeRightTabsState())
    expect(migrateLegacyRightPanelMode('terminal')).toEqual(emptyCodeRightTabsState())
  })

  it('normalizes duplicates and fails closed for invalid persisted values', () => {
    const state = normalizeCodeRightTabsState({
      version: 1,
      tabs: [
        BUILTIN_RIGHT_PANEL_IDS.files,
        'bad',
        BUILTIN_RIGHT_PANEL_IDS.terminal,
        BUILTIN_RIGHT_PANEL_IDS.files
      ],
      activeId: 'bad',
      expanded: true
    })
    expect(state).toEqual({
      version: 1,
      tabs: [BUILTIN_RIGHT_PANEL_IDS.files],
      activeId: BUILTIN_RIGHT_PANEL_IDS.files,
      expanded: true
    })
    expect(normalizeStoredCodeRightTabsRegistry({ version: 9 })).toEqual({
      version: 1,
      workspaces: {}
    })
    expect(openCodeRightTab(
      emptyCodeRightTabsState(),
      BUILTIN_RIGHT_PANEL_IDS.terminal
    )).toEqual(emptyCodeRightTabsState())
  })

  it('removes unavailable contributions without disturbing retained order', () => {
    let state = openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.files)
    state = openCodeRightTab(state, 'extension:acme.tools/issues')
    state = openCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.subagents)
    const retained = retainCodeRightTabs(
      state,
      new Set([BUILTIN_RIGHT_PANEL_IDS.files, BUILTIN_RIGHT_PANEL_IDS.subagents])
    )
    expect(retained.tabs).toEqual([
      BUILTIN_RIGHT_PANEL_IDS.files,
      BUILTIN_RIGHT_PANEL_IDS.subagents
    ])
    expect(retained.activeId).toBe(BUILTIN_RIGHT_PANEL_IDS.subagents)
  })

  it('hides a saved Graph tab while Graph is disabled', () => {
    let state = openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.files)
    state = openCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.graph)

    expect(codeRightTabsForGraphVisibility(state, false)).toMatchObject({
      tabs: [BUILTIN_RIGHT_PANEL_IDS.files],
      activeId: BUILTIN_RIGHT_PANEL_IDS.files
    })
    expect(codeRightTabsForGraphVisibility(state, true)).toBe(state)
  })

  it('opens worker tabs live but never restores them from a saved layout', () => {
    const worker = workerSessionTabId('thr_worker')
    const open = openCodeRightTab(openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.workers), worker)
    expect(open.tabs).toEqual([BUILTIN_RIGHT_PANEL_IDS.workers, worker])
    expect(open.activeId).toBe(worker)
    const restored = normalizeCodeRightTabsState(JSON.parse(JSON.stringify(open)))
    expect(restored.tabs).toEqual([BUILTIN_RIGHT_PANEL_IDS.workers])
    expect(restored.activeId).toBe(BUILTIN_RIGHT_PANEL_IDS.workers)
  })
})
