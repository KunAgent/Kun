import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { captureReaderPage, registerReaderIpc } from './web-reader-ipc'

const mocks = vi.hoisted(() => ({ handle: vi.fn(), removeHandler: vi.fn(), run: vi.fn(), policy: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: mocks }))
vi.mock('./ipc/app-ipc-handler-utils', () => ({ assertTrustedWorkbenchSender: vi.fn() }))
vi.mock('./dev-preview-capture', () => ({ authorizedReaderGuest: vi.fn() }))
vi.mock('./web-reader-service', () => ({ runReaderJob: mocks.run, readerPolicy: mocks.policy }))

function fakePage() {
  const webContents = Object.assign(new EventEmitter(), {
    getURL: () => 'https://example.org/article?private=yes#part', mainFrame: {},
    executeJavaScriptInIsolatedWorld: vi.fn(async () => '<p>Rendered</p>')
  })
  const target = { guest: webContents as unknown as WebContents, generation: 1 }
  return { webContents, target }
}

describe('web reader IPC', () => {
  it('rejects navigation during capture and changes of generation during parsing', async () => {
    const { webContents, target } = fakePage()
    const controller = new AbortController()
    const capture = captureReaderPage(() => target, controller.signal)
    webContents.emit('did-start-navigation')
    await expect(capture).rejects.toThrow(/changed/)
    expect(webContents.listenerCount('did-start-navigation')).toBe(0)
    const next = await captureReaderPage(() => target, controller.signal)
    expect(next.html).toBe('<p>Rendered</p>')
    target.generation++
    expect(next.assertCurrent).toThrow(/changed/)
    next.release()
    expect(webContents.listenerCount('did-start-navigation')).toBe(0)
  })

  it('releases the listener even on a frozen guest and never evaluates after shutdown', async () => {
    const { webContents, target } = fakePage()
    webContents.executeJavaScriptInIsolatedWorld.mockImplementation(() => new Promise<string>(() => {}))
    const controller = new AbortController()
    const capture = captureReaderPage(() => target, controller.signal)
    controller.abort()
    await expect(capture).rejects.toThrow(/cancelled/)
    expect(webContents.listenerCount('did-start-navigation')).toBe(0)
    await expect(captureReaderPage(() => target, controller.signal)).rejects.toThrow()
    expect(webContents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledOnce()
  })

  it('only reads for the owning workbench, strips guest query parameters and rejects supplied HTML', async () => {
    const { target, webContents } = fakePage()
    const win = { webContents: { id: 42 } }
    const input = { kind: 'browser', threadId: 't', sessionId: 's', tabId: 'tab', url: webContents.getURL() }
    mocks.policy.mockResolvedValue({ denyDomains: [], allowDomains: [] })
    mocks.run.mockResolvedValue({ text: 'Rendered' })
    const dispose = registerReaderIpc({ manager: { readerTarget: () => target }, getMainWindow: () => win, getSettings: async () => ({}) } as never)
    try {
      const handle = mocks.handle.mock.calls.at(-1)![1]
      const event = { sender: win.webContents }
      await expect(handle({ sender: { id: 5 } }, input)).rejects.toThrow(/owning/)
      await expect(handle(event, { ...input, html: 'forged' })).rejects.toThrow()
      expect(mocks.run).not.toHaveBeenCalled()
      await expect(handle(event, input)).resolves.toMatchObject({ ok: true, page: { text: 'Rendered' } })
      expect(mocks.run.mock.calls[0][0]).toMatchObject({ url: 'https://example.org/article', html: '<p>Rendered</p>' })
      expect(webContents.listenerCount('did-start-navigation')).toBe(0)
    } finally { dispose() }
    expect(mocks.removeHandler).toHaveBeenCalledWith('web-reader:read')
  })
})
