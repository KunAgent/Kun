import { describe, expect, it } from 'vitest'
import { normalizeWorkbenchRoute } from './workbench-route'

describe('normalizeWorkbenchRoute', () => {
  it('projects the legacy standalone Design route through Code', () => {
    expect(normalizeWorkbenchRoute('design')).toBe('chat')
    expect(normalizeWorkbenchRoute('ade')).toBe('chat')
  })

  it('opens the retired Rooms mode as Code conversations', () => {
    expect(normalizeWorkbenchRoute('rooms')).toBe('agent-chat')
  })

  it.each(['chat', 'agent-chat', 'write', 'papers', 'plugins', 'extensions', 'board', 'schedule', 'workflow'])(
    'preserves the active %s route',
    (route) => {
      expect(normalizeWorkbenchRoute(route)).toBe(route)
    }
  )

  it('falls back to chat for desktop wardrobe routes but preserves remote routes', () => {
    expect(normalizeWorkbenchRoute('wardrobe', false)).toBe('chat')
    expect(normalizeWorkbenchRoute('wardrobe', true)).toBe('wardrobe')
  })

  it('keeps desktop infinite canvas separate from design, whiteboards and remote clients', () => {
    expect(normalizeWorkbenchRoute('canvas', false)).toBe('canvas')
    expect(normalizeWorkbenchRoute('canvas', true)).toBe('chat')
  })

  it('falls back to chat for an unknown persisted route', () => {
    expect(normalizeWorkbenchRoute('removed-surface')).toBe('chat')
  })
})
