import { describe, expect, it, vi } from 'vitest'
import { formatWriteRailBadge, resolveWriteRailItems } from './write-side-rail-items'

const defaults = { reviewCount: 0, referenceCount: 0, assistantRunning: false, documentTools: true }
const permanent = ['assistant', 'papers', 'artifacts', 'todos', 'notes']
const secondary = ['mcpSkills', 'usage']

describe('resolveWriteRailItems', () => {
  it('shows plugins alongside shared tools only when the desktop Orca bridge is available', () => {
    const kunGui = { orcaPlugins: vi.fn(), isRemoteWeb: false }
    vi.stubGlobal('window', { kunGui })
    try {
      const tools = () => resolveWriteRailItems({ ...defaults, documentTools: false })
        .filter((item) => item.group === 'secondary').map((item) => item.id)
      expect(tools()).toEqual(['mcpSkills', 'orca', 'usage'])
      kunGui.isRemoteWeb = true
      expect(tools()).toEqual(secondary)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('orders permanent tools, document tools and shared tools', () => {
    const items = resolveWriteRailItems(defaults)
    expect(items.map((item) => item.id)).toEqual([...permanent, 'outline', 'review', 'references', ...secondary])
    expect(items.filter((item) => item.group === 'secondary').map((item) => item.id)).toEqual(secondary)
    expect(items.filter((item) => item.group === 'document').map((item) => item.id)).toEqual(['outline', 'review', 'references'])
    expect(items.some((item) => item.badge || item.running)).toBe(false)
  })

  it('badges pending reviews and to-dos in accent and resource counts in neutral', () => {
    const items = resolveWriteRailItems({
      ...defaults, reviewCount: 2, referenceCount: 3, todoCount: 6, paperCount: 12, assistantRunning: true
    })
    const byId = Object.fromEntries(items.map((item) => [item.id, item]))
    expect(byId.review?.badge).toEqual({ count: 2, tone: 'accent' })
    expect(byId.todos?.badge).toEqual({ count: 6, tone: 'accent' })
    expect(byId.references?.badge).toEqual({ count: 3, tone: 'neutral' })
    expect(byId.papers?.badge).toEqual({ count: 12, tone: 'neutral' })
    expect(byId.assistant?.running).toBe(true)
  })

  it('keeps the libraries without search results and omits document tools when no document is active', () => {
    const items = resolveWriteRailItems({ ...defaults, reviewCount: 4, referenceCount: 1, documentTools: false })
    expect(items.map((item) => item.id)).toEqual([...permanent, ...secondary])
    expect(items.some((item) => item.badge)).toBe(false)
  })

  it('caps badge text', () => {
    expect(formatWriteRailBadge(7)).toBe('7')
    expect(formatWriteRailBadge(120)).toBe('99+')
  })
})
