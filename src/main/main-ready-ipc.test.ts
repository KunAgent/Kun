import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  mainWindow: null as unknown,
  openPath: vi.fn(async () => '')
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/kun-test-user-data', quit: vi.fn() },
  dialog: { showSaveDialog: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => {
      state.handlers.set(channel, handler)
    }
  },
  shell: { openPath: state.openPath }
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, mkdir: vi.fn(async () => undefined) }
})

vi.mock('./main-app-context', () => ({
  developmentRendererUrl: () => 'http://127.0.0.1:5173/index.html',
  mainState: {
    get mainWindow() { return state.mainWindow },
    logDir: '/tmp/kun-test-logs',
    openDailyNotes: null,
    settledRuntimeSettings: null,
    startupState: { payload: () => ({ phase: 'shell' }) }
  }
}))

vi.mock('./main-window', () => ({
  trustedWorkbenchRendererUrl: () => 'http://127.0.0.1:5173/index.html'
}))

vi.mock('./daily-notes/window', () => ({
  registerDailyNotesIpc: vi.fn(() => vi.fn())
}))

import { registerShellIpc } from './main-ready-ipc'

describe('registerShellIpc sender trust', () => {
  const mainFrame = { processId: 10, routingId: 20, detached: false, url: 'http://127.0.0.1:5173/index.html' }
  const contents = { id: 7, mainFrame }

  beforeEach(() => {
    state.handlers.clear()
    state.openPath.mockClear()
    state.mainWindow = { isDestroyed: () => false, webContents: contents }
    registerShellIpc({ locale: 'en', theme: 'light' })
  })

  it('rejects untrusted senders on log:open-dir and allows the trusted workbench frame', async () => {
    const handler = state.handlers.get('log:open-dir')!
    await expect(handler({ sender: { id: 99 }, senderFrame: mainFrame }))
      .rejects.toThrow(/trusted workbench frame/)
    expect(state.openPath).not.toHaveBeenCalled()

    await expect(handler({ sender: contents, senderFrame: mainFrame })).resolves.toEqual({ ok: true })
    expect(state.openPath).toHaveBeenCalledWith('/tmp/kun-test-logs')
  })
})
