/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addTabToGroup, emptyWriteEditorLayout } from '../../write/write-editor-layout'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { useWriteRightPanel } from './use-write-right-panel'
import { useWriteRightTabs } from './use-write-right-tabs'

const workspace = useWriteWorkspaceStore
const original = workspace.getState()
let root: Root
let result: ReturnType<typeof useWriteRightTabs>
const onCollapse = vi.fn(() => {
  const state = workspace.getState()
  state.setWriteRightPanelState({ ...state.writeRightPanel, expanded: false })
})

function Probe() {
  result = useWriteRightTabs({ ...useWriteRightPanel(), onCollapse })
  return null
}

function mount(): void {
  act(() => root.render(createElement(Probe)))
}

beforeEach(({ task }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.createElement('div'))
  workspace.setState({
    workspaceRoot: `/work/${task.id}`,
    editorLayout: emptyWriteEditorLayout(),
    activeFilePath: null,
    activeWhiteboardId: null,
    writeRightPanel: { activeId: 'assistant', expanded: true }
  })
})

afterEach(() => {
  act(() => root.unmount())
  workspace.setState(original, true)
  onCollapse.mockClear()
  vi.unstubAllGlobals()
})

describe('Work right tool tabs', () => {
  it('tracks rail and programmatic opens in first-open order without a centered assistant', () => {
    mount()
    expect(result.tabs).toEqual([])
    act(() => original.toggleWriteRightPanel('notes'))
    expect(result.tabs).toEqual(['notes'])
    act(() => original.openWriteRightPanel('papers'))
    expect(result.tabs).toEqual(['notes', 'papers'])
    act(() => result.onActivate('notes'))
    expect(workspace.getState().writeRightPanel).toEqual({ activeId: 'notes', expanded: true })
    expect(result.tabs).toEqual(['notes', 'papers'])
    act(() => original.openWriteRightPanel('subagents'))
    expect(result.tabs).toEqual(['notes', 'papers'])
  })

  it('closes inactive tabs without switching and prefers the right neighbor then the left', () => {
    mount()
    for (const id of ['notes', 'todos', 'papers', 'usage'] as const) {
      act(() => original.openWriteRightPanel(id))
    }
    act(() => result.onActivate('todos'))
    act(() => result.onClose('usage'))
    expect(workspace.getState().writeRightPanel.activeId).toBe('todos')
    act(() => result.onClose('todos'))
    expect(workspace.getState().writeRightPanel.activeId).toBe('papers')
    act(() => result.onClose('papers'))
    expect(workspace.getState().writeRightPanel.activeId).toBe('notes')
    expect(result.tabs).toEqual(['notes'])
    expect(onCollapse).not.toHaveBeenCalled()
    act(() => result.onClose('notes'))
    expect(onCollapse).toHaveBeenCalledTimes(1)
    expect(result.tabs).toEqual([])
    act(() => original.openWriteRightPanel('usage'))
    expect(result.tabs).toEqual(['usage'])
  })

  it('retains document order across collapse and unmount, hiding unavailable tools only temporarily', () => {
    const file = '/work/page.md'
    const editorLayout = addTabToGroup(emptyWriteEditorLayout(), 'primary', file, 'rich')
    workspace.setState({ activeFilePath: file, editorLayout })
    mount()
    expect(result.tabs).toEqual(['assistant'])
    act(() => original.openWriteRightPanel('outline'))
    act(() => original.toggleWriteRightPanel('outline'))
    act(() => root.render(null))
    original.openWriteRightPanel('notes')
    mount()
    expect(result.tabs).toEqual(['assistant', 'outline', 'notes'])
    act(() => workspace.setState({ activeFilePath: null }))
    expect(result.tabs).toEqual(['assistant', 'notes'])
    act(() => workspace.setState({ editorLayout: emptyWriteEditorLayout() }))
    expect(result.tabs).toEqual(['notes'])
    act(() => result.onClose('notes'))
    expect(onCollapse).toHaveBeenCalledTimes(1)
    expect(result.tabs).toEqual([])
    act(() => root.render(null))
    workspace.setState({ activeFilePath: file, editorLayout })
    original.openWriteRightPanel('review')
    mount()
    expect(result.tabs).toEqual(['assistant', 'outline', 'review'])
  })

  it('keeps independent orders when moving between workspaces', () => {
    const first = workspace.getState().workspaceRoot
    mount()
    act(() => original.openWriteRightPanel('notes'))
    act(() => original.openWriteRightPanel('usage'))
    act(() => workspace.setState({ workspaceRoot: `${first}-other` }))
    expect(result.tabs).toEqual(['usage'])
    act(() => original.openWriteRightPanel('papers'))
    act(() => original.openWriteRightPanel('usage'))
    act(() => workspace.setState({ workspaceRoot: first }))
    expect(result.tabs).toEqual(['notes', 'usage'])
  })
})
