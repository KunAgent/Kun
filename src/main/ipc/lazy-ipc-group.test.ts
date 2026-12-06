import { describe, expect, it, vi } from 'vitest'
import { registerLazyIpcGroup } from './lazy-ipc-group'

describe('registerLazyIpcGroup', () => {
  it('registers all channels eagerly and loads the domain module once on first invoke', async () => {
    const table = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipcMain = {
      handle: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
        table.set(channel, handler)
      }),
      removeHandler: vi.fn((channel: string) => {
        table.delete(channel)
      })
    }

    const load = vi.fn(async () => {
      ipcMain.handle('demo:ping', async (_event, value: unknown) => `pong:${String(value)}`)
      ipcMain.handle('demo:echo', async (_event, value: unknown) => value)
    })

    registerLazyIpcGroup({
      ipcMain: ipcMain as never,
      channels: ['demo:ping', 'demo:echo'],
      register: load
    })

    expect([...table.keys()]).toEqual(['demo:ping', 'demo:echo'])
    expect(load).not.toHaveBeenCalled()

    const [first, second] = await Promise.all([
      table.get('demo:ping')!({}, 'a'),
      table.get('demo:echo')!({}, 42)
    ])
    expect(first).toBe('pong:a')
    expect(second).toBe(42)
    expect(load).toHaveBeenCalledTimes(1)

    // Subsequent invokes run directly against the real handler.
    expect(await table.get('demo:ping')!({}, 'b')).toBe('pong:b')
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('serializes concurrent first-invokes across distinct lazy groups without leaking ipcMain.handle', async () => {
    const table = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const originalHandle = vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      if (table.has(channel)) {
        throw new Error(`Attempted to register a second handler for '${channel}'`)
      }
      table.set(channel, handler)
    })
    const ipcMain = {
      handle: originalHandle,
      removeHandler: vi.fn((channel: string) => {
        table.delete(channel)
      })
    }

    let releaseA!: () => void
    const gateA = new Promise<void>((resolve) => { releaseA = resolve })
    let releaseB!: () => void
    const gateB = new Promise<void>((resolve) => { releaseB = resolve })

    registerLazyIpcGroup({
      ipcMain: ipcMain as never,
      channels: ['alpha:one'],
      register: async () => {
        await gateA
        ipcMain.handle('alpha:one', async (_event, value: unknown) => `alpha:${String(value)}`)
      }
    })
    registerLazyIpcGroup({
      ipcMain: ipcMain as never,
      channels: ['beta:one'],
      register: async () => {
        await gateB
        ipcMain.handle('beta:one', async (_event, value: unknown) => `beta:${String(value)}`)
      }
    })

    const callA = table.get('alpha:one')!({}, 'x')
    const callB = table.get('beta:one')!({}, 'y')

    // Release B before A to simulate out-of-order dynamic import completion.
    releaseB()
    await Promise.resolve()
    releaseA()

    await expect(Promise.all([callA, callB])).resolves.toEqual(['alpha:x', 'beta:y'])
    expect(ipcMain.handle).toBe(originalHandle)
    expect(await table.get('alpha:one')!({}, 'z')).toBe('alpha:z')
    expect(await table.get('beta:one')!({}, 'w')).toBe('beta:w')
  })

  it('restores ipcMain.handle and lets other queued groups proceed when a registration fails', async () => {
    const table = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const originalHandle = vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      if (table.has(channel)) {
        throw new Error(`Attempted to register a second handler for '${channel}'`)
      }
      table.set(channel, handler)
    })
    const ipcMain = {
      handle: originalHandle,
      removeHandler: vi.fn((channel: string) => {
        table.delete(channel)
      })
    }

    registerLazyIpcGroup({
      ipcMain: ipcMain as never,
      channels: ['broken:call'],
      register: async () => {
        await Promise.resolve()
        throw new Error('boom')
      }
    })
    registerLazyIpcGroup({
      ipcMain: ipcMain as never,
      channels: ['healthy:call'],
      register: async () => {
        ipcMain.handle('healthy:call', async () => 'ok')
      }
    })

    const brokenPromise = table.get('broken:call')!({})
    const healthyPromise = table.get('healthy:call')!({})

    await expect(brokenPromise).rejects.toThrow('boom')
    await expect(healthyPromise).resolves.toBe('ok')
    expect(ipcMain.handle).toBe(originalHandle)
  })
})
