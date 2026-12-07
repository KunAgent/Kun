import { describe, expect, it } from 'vitest'
import { Bot, Compass, Feather, SearchCheck } from 'lucide-react'
import {
  isLucideCatalogLoaded,
  knownLucideIcon,
  loadLucideIconNames,
  loadLucideIcons
} from './lucide-icon-catalog'

/**
 * Lucide icons are `ForwardRefExoticComponent` objects, not plain functions, so
 * "is a component" has to be asserted through the forward-ref marker plus
 * renderability rather than `typeof value === 'function'`.
 */
function expectLucideIconComponent(value: unknown): void {
  expect(value).toBeTruthy()
  expect(typeof value === 'object' || typeof value === 'function').toBe(true)
  expect((value as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for('react.forward_ref'))
}

describe('lucide icon catalog', () => {
  it('resolves the built-in persona icons to the same components the barrel exports', () => {
    expect(isLucideCatalogLoaded()).toBe(false)
    expect(knownLucideIcon('Bot')).toBe(Bot)
    expect(knownLucideIcon('Compass')).toBe(Compass)
    expect(knownLucideIcon('Feather')).toBe(Feather)
    expect(knownLucideIcon('SearchCheck')).toBe(SearchCheck)
    expect(knownLucideIcon('Rocket')).toBeNull()
  })

  it('exposes real components and their names once the lazy barrel loads', async () => {
    const icons = await loadLucideIcons()
    const names = await loadLucideIconNames()
    expect(isLucideCatalogLoaded()).toBe(true)
    expectLucideIconComponent(icons.Bot)
    expectLucideIconComponent(icons.Rocket)
    expect(knownLucideIcon('Rocket')).toBe(icons.Rocket)
    expect(names).toContain('Bot')
    expect(names).toContain('Rocket')
  })

  it('answers unknown persisted names with null, not a stale icon', async () => {
    await loadLucideIcons()
    expect(knownLucideIcon('KunMissingLucideIcon')).toBeNull()
  })
})
