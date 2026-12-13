import { describe, expect, it } from 'vitest'
import {
  collapseWriteRightPanelState,
  normalizeWriteRightPanelState,
  openWriteRightPanelState,
  parseStoredWriteRightPanelState,
  resolveWriteRightPanelId,
  serializeWriteRightPanelState,
  toggleWriteRightPanelState,
  writeAssistantOpenFor
} from './write-right-panel-state'

describe('write right panel state', () => {
  it('toggles: the visible tool collapses, any other tool opens', () => {
    const open = { expanded: true, activeId: 'assistant' as const }
    expect(toggleWriteRightPanelState(open, 'assistant')).toEqual({ expanded: false, activeId: 'assistant' })
    expect(toggleWriteRightPanelState(open, 'outline')).toEqual({ expanded: true, activeId: 'outline' })
    expect(toggleWriteRightPanelState({ expanded: false, activeId: 'outline' }, 'outline'))
      .toEqual({ expanded: true, activeId: 'outline' })
  })

  it('opens and collapses without losing the active tool', () => {
    const collapsed = collapseWriteRightPanelState({ expanded: true, activeId: 'review' })
    expect(collapsed).toEqual({ expanded: false, activeId: 'review' })
    expect(openWriteRightPanelState(collapsed, 'subagents')).toEqual({ expanded: true, activeId: 'subagents' })
  })

  it('projects the legacy assistantOpen flag', () => {
    expect(writeAssistantOpenFor({ expanded: true, activeId: 'assistant' })).toBe(true)
    expect(writeAssistantOpenFor({ expanded: true, activeId: 'outline' })).toBe(false)
    expect(writeAssistantOpenFor({ expanded: false, activeId: 'assistant' })).toBe(false)
  })

  it('round-trips the stored record and migrates the legacy flag', () => {
    const state = { expanded: false, activeId: 'references' as const }
    expect(parseStoredWriteRightPanelState(serializeWriteRightPanelState(state), '1')).toEqual(state)
    expect(parseStoredWriteRightPanelState(null, '0')).toEqual({ expanded: false, activeId: 'assistant' })
    expect(parseStoredWriteRightPanelState(null, null)).toEqual({ expanded: true, activeId: 'assistant' })
    expect(parseStoredWriteRightPanelState('{bad json', '0')).toEqual({ expanded: false, activeId: 'assistant' })
  })

  it.each(['papers', 'artifacts', 'todos', 'notes'] as const)('restores %s but never reopens a collapsed tool on stage', (activeId) => {
    const state = { expanded: true, activeId }
    expect(parseStoredWriteRightPanelState(serializeWriteRightPanelState(state), null)).toEqual(state)
    expect(resolveWriteRightPanelId(state, false)).toBe(activeId)
    expect(resolveWriteRightPanelId(collapseWriteRightPanelState(state), false)).toBe('assistant')
  })

  it('falls back to the assistant for unavailable tools without changing the stored choice', () => {
    const state = { expanded: true, activeId: 'review' as const }
    expect(resolveWriteRightPanelId(state, false)).toBe('assistant')
    expect(resolveWriteRightPanelId(state, true)).toBe('review')
    expect(resolveWriteRightPanelId({ expanded: true, activeId: 'subagents' }, true)).toBe('assistant')
  })

  it('rejects unknown tools and malformed records', () => {
    expect(normalizeWriteRightPanelState({ expanded: true, activeId: 'terminal' })).toBeNull()
    expect(normalizeWriteRightPanelState({ expanded: 'yes', activeId: 'outline' })).toBeNull()
    expect(normalizeWriteRightPanelState(null)).toBeNull()
  })
})
