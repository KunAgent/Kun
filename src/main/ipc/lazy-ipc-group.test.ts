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
})
