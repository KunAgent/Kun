import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { MobileLinkAuthorities } from './authorities'
import { ComputerGrantPreferences } from './computer-grant-preferences'

it('keeps explicit restrictions across restarts and isolates each account, grant and phone', () => {
  const root = mkdtempSync(join(tmpdir(), 'kun-grants-'))
  try {
    const load = (owner = 'owner', id = 'grant') => {
      const store = new ComputerGrantPreferences(root)
      const grants = new MobileLinkAuthorities(() => ({ owner, store }))
      grants.sync([{ controllerId: 'pc', id, purpose: 'desktop' }, { controllerId: 'phone', id: 'phone' }],
        ['personal'], ['desktop.view', 'desktop.control', 'desktop.unlock'])
      return { store, grants }
    }
    const { store, grants } = load()
    expect(store.unlockPreference.allowed()).toBe(true)
    expect(grants.scopes('pc', 'grant')).toContain('desktop.unlock')
    expect(() => grants.set('pc', 'grant', ['desktop.view', 'desktop.unlock'])).toThrow('INVALID_SCOPES')
    grants.set('pc', 'grant', ['desktop.view', 'desktop.control'])
    expect(load().grants.scopes('pc', 'grant')).not.toContain('desktop.unlock')
    expect(load('other').grants.scopes('pc', 'grant')).toContain('desktop.unlock')
    expect(load('owner', 'new').grants.scopes('pc', 'new')).toContain('desktop.unlock')
    expect(load().grants.scopes('phone', 'phone')).toEqual(['personal'])
    grants.set('pc', 'grant', [])
    expect(load().grants.scopes('pc', 'grant')).toEqual([])
    store.unlockPreference.set(false)
    expect(load().store.unlockPreference.allowed()).toBe(false)
    store.unlockPreference.set(true)
    expect(load().store.unlockPreference.allowed()).toBe(true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
