import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { JsonSettingsStore } from './settings-store'

describe('desktop close behavior persistence', () => {
  it.each([
    [{ closeAction: 'ask' as const }, { closeAction: 'ask', closeToTray: false }],
    [{ closeAction: 'tray' as const }, { closeAction: 'tray', closeToTray: true }],
    [{ closeAction: 'quit' as const }, { closeAction: 'quit', closeToTray: false }],
    [{ closeToTray: true }, { closeAction: 'tray', closeToTray: true }],
    [{ closeToTray: false }, { closeAction: 'ask', closeToTray: false }]
  ])('preserves close preference %j and normalizes closeToTray without forcing quit', async (stored, expected) => {
    const userDataDir = await mkdtemp(join(tmpdir(), 'kun-close-behavior-'))
    try {
      const settingsPath = join(userDataDir, 'kun-settings.json')
      const store = new JsonSettingsStore(userDataDir)
      const original = await store.load()
      await writeFile(settingsPath, JSON.stringify({
        ...original,
        locale: 'zh',
        appBehavior: { openAtLogin: true, startMinimized: true, keepAwake: true, useSystemTitleBar: true, ...stored }
      }))
      const loaded = await new JsonSettingsStore(userDataDir).load()
      expect(loaded.locale).toBe('zh')
      expect(loaded.appBehavior).toEqual({
        openAtLogin: true, startMinimized: true, keepAwake: true, useSystemTitleBar: true,
        ...expected
      })
      expect((await new JsonSettingsStore(userDataDir).load()).appBehavior).toEqual(loaded.appBehavior)
    } finally {
      await rm(userDataDir, { recursive: true, force: true })
    }
  })
})
