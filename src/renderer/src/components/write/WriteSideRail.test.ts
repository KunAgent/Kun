import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { useWriteEditorBridge } from '../../write/write-editor-bridge'
import { WriteSideRail } from './WriteSideRail'

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, options?: { count?: number }) =>
    options?.count !== undefined ? `${key}:${options.count}` : key })
}))
vi.mock('./WorkDailyPanel', () => ({ useWorkTodoCount: () => 125 }))

let renderer: ReactTestRenderer
function railButton(id: string) {
  return renderer.root.find((node) => node.type === 'button' && node.props['data-write-rail-item'] === id)
}

describe('WriteSideRail', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    useWriteWorkspaceStore.setState({ workspaceRoot: '', activeFilePath: 'draft.md' })
    useWriteWorkspaceStore.getState().openWriteRightPanel('assistant')
    act(() => { renderer = create(createElement(WriteSideRail)) })
  })
  afterEach(() => {
    act(() => renderer.unmount())
    useWriteWorkspaceStore.setState({ workspaceRoot: '', activeFilePath: null, activeWhiteboardId: null })
    useWriteWorkspaceStore.getState().openWriteRightPanel('assistant')
    useWriteEditorBridge.setState({ reviewChunks: [] })
    vi.unstubAllGlobals()
  })

  it('toggles panels and collapses when the visible tool is clicked again', () => {
    expect(railButton('assistant').props['aria-pressed']).toBe(true)
    act(() => railButton('outline').props.onClick())
    expect(useWriteWorkspaceStore.getState().writeRightPanel).toEqual({ expanded: true, activeId: 'outline' })
    expect(useWriteWorkspaceStore.getState().assistantOpen).toBe(false)
    act(() => railButton('outline').props.onClick())
    expect(useWriteWorkspaceStore.getState().writeRightPanel).toEqual({ expanded: false, activeId: 'outline' })
    expect(railButton('outline').props['aria-pressed']).toBe(false)
  })

  it('labels the review and to-do badges with uncapped pending counts', () => {
    act(() => useWriteEditorBridge.setState({
      reviewChunks: [
        { id: 'a', kind: 'added', before: '', after: 'x' },
        { id: 'b', kind: 'removed', before: 'y', after: '' }
      ]
    }))
    expect(railButton('review').props['aria-label']).toBe('workRailReviewCount:2')
    expect(railButton('todos').props['aria-label']).toBe('workRailTodosCount:125')
    expect(railButton('todos').findByType('span').children).toEqual(['99+'])
  })

  it('hides document tools over a whiteboard', () => {
    act(() => useWriteWorkspaceStore.setState({ activeWhiteboardId: 'board' }))
    for (const id of ['outline', 'review', 'references']) {
      expect(renderer.root.findAllByProps({ 'data-write-rail-item': id })).toHaveLength(0)
    }
  })

  it('returns to the conversation on a second stage click, including shared tools', () => {
    act(() => useWriteWorkspaceStore.setState({ workspaceRoot: '/work', activeFilePath: null }))
    for (const id of ['papers', 'artifacts', 'todos', 'notes', 'mcpSkills', 'usage']) {
      act(() => railButton(id).props.onClick())
      expect(railButton(id).props['aria-pressed']).toBe(true)
      act(() => railButton(id).props.onClick())
      expect(useWriteWorkspaceStore.getState().writeRightPanel).toEqual({ expanded: true, activeId: 'assistant' })
    }
    act(() => railButton('assistant').props.onClick())
    expect(useWriteWorkspaceStore.getState().assistantOpen).toBe(true)
  })
})
