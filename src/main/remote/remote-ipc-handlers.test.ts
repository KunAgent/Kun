import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { quit: vi.fn() },
  dialog: { showSaveDialog: vi.fn() }
}))

vi.mock('../main-window', () => ({
  trustedWorkbenchRendererUrl: () => 'http://127.0.0.1:5173/index.html'
}))

const tailscaleMock = vi.hoisted(() => ({
  detectTailscaleAccess: vi.fn(async () => ({ installed: false, running: false, urls: [] }))
}))

vi.mock('./remote-tailscale', () => ({
  detectTailscaleAccess: tailscaleMock.detectTailscaleAccess
}))

import { registerRemoteAccessIpc } from './remote-ipc-handlers'
import { RemoteClientSender } from './remote-sender'

const CHANNELS = [
  'remote:status:get',
  'remote:config:set',
  'remote:password:set',
  'remote:sessions:revoke',
  'remote:tailscale:detect'
] as const

describe('registerRemoteAccessIpc host sender trust', () => {
  const handlers = new Map<string, (event: unknown, payload?: unknown) => Promise<unknown>>()
  const mainFrame = { processId: 10, routingId: 20, detached: false, url: 'http://127.0.0.1:5173/index.html' }
  const hostContents = { id: 7, mainFrame }
  const mainWindow = { isDestroyed: () => false, webContents: hostContents }
  const service = {
    status: vi.fn(() => ({ enabled: false })),
    revokeAllSessions: vi.fn(),
    sync: vi.fn(async () => undefined)
  }
  const applySettingsPatch = vi.fn(async () => ({ remote: { passwordHash: 'hashed' } }))
  const getSettings = vi.fn(async () => ({ remote: { passwordHash: 'hashed' } }))

  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
    registerRemoteAccessIpc({
      ipcMain: {
        handle: (channel: string, handler: (event: unknown, payload?: unknown) => Promise<unknown>) => {
          handlers.set(channel, handler)
        }
      } as never,
      getMainWindow: () => mainWindow as never,
      service: service as never,
      applySettingsPatch: applySettingsPatch as never,
      getSettings: getSettings as never
    })
  })

  it('rejects untrusted frames on all remote management channels', async () => {
    const untrusted = { sender: { id: 99 }, senderFrame: mainFrame }
    const subframe = { sender: hostContents, senderFrame: { ...mainFrame, routingId: 21 } }
    for (const channel of CHANNELS) {
      await expect(handlers.get(channel)!(untrusted, 'secret123')).rejects.toThrow(/trusted workbench frame/)
      await expect(handlers.get(channel)!(subframe, 'secret123')).rejects.toThrow(/trusted workbench frame/)
    }
    expect(service.status).not.toHaveBeenCalled()
    expect(service.revokeAllSessions).not.toHaveBeenCalled()
    expect(applySettingsPatch).not.toHaveBeenCalled()
    expect(tailscaleMock.detectTailscaleAccess).not.toHaveBeenCalled()
  })

  it('explicitly rejects RemoteClientSender on all host-only remote management channels', async () => {
    const remoteSender = new RemoteClientSender('remote-1', () => undefined)
    try {
      for (const channel of CHANNELS) {
        await expect(handlers.get(channel)!({ sender: remoteSender }, 'secret123'))
          .rejects.toThrow(/host desktop workbench/)
      }
      expect(service.status).not.toHaveBeenCalled()
      expect(service.revokeAllSessions).not.toHaveBeenCalled()
      expect(applySettingsPatch).not.toHaveBeenCalled()
      expect(tailscaleMock.detectTailscaleAccess).not.toHaveBeenCalled()
    } finally {
      remoteSender.destroy()
    }
  })

  it('allows the trusted host desktop workbench main frame', async () => {
    const trusted = { sender: hostContents, senderFrame: mainFrame }
    await expect(handlers.get('remote:status:get')!(trusted)).resolves.toEqual({ enabled: false })
    await expect(handlers.get('remote:config:set')!(trusted, { enabled: false })).resolves.toEqual({ enabled: false })
    await expect(handlers.get('remote:password:set')!(trusted, 'new-password')).resolves.toEqual({ enabled: false })
    await expect(handlers.get('remote:sessions:revoke')!(trusted)).resolves.toEqual({ enabled: false })
    await expect(handlers.get('remote:tailscale:detect')!(trusted)).resolves.toEqual({
      installed: false,
      running: false,
      urls: []
    })
    expect(applySettingsPatch).toHaveBeenCalledTimes(2)
    expect(service.revokeAllSessions).toHaveBeenCalledTimes(3)
  })
})
