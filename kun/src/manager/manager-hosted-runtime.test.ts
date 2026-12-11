import { afterEach, describe, expect, it, vi } from 'vitest'

let pendingStart: (() => void) | undefined
const stopSpy = vi.fn(async () => undefined)

vi.mock('../cli/serve-main.js', () => ({
  startHostedRuntime: vi.fn(async () => {
    await new Promise<void>((resolve) => { pendingStart = resolve })
    return {
      startupInfo: {
        service: 'kun',
        mode: 'serve',
        host: '127.0.0.1',
        port: 18999,
        dataDir: '/tmp/data',
        instanceId: 'hosted-1',
        startedAt: new Date().toISOString(),
        message: 'ready'
      },
      stop: stopSpy
    }
  })
}))

import { attachHostedRuntimeIpc } from './manager-hosted-runtime.js'

afterEach(() => {
  pendingStart?.()
  pendingStart = undefined
  stopSpy.mockClear()
})

describe('attachHostedRuntimeIpc', () => {
  it('bounds stopActive wait when hosted runtime startup is still pending', async () => {
    const controller = attachHostedRuntimeIpc({ discovery: {} } as never)
    try {
      process.emit('message' as never, {
        type: 'kun-hosted-runtime-start',
        requestId: 1,
        args: [],
        env: {}
      } as never)
      await new Promise((resolve) => setTimeout(resolve, 20))
      controller.dispose()
      const startedAt = Date.now()
      await expect(controller.stopActive(120)).rejects.toThrow('Hosted Runtime cleanup is still pending')
      const elapsed = Date.now() - startedAt
      expect(elapsed).toBeLessThan(1_000)
      pendingStart?.()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(stopSpy).toHaveBeenCalledOnce()
    } finally {
      controller.dispose()
    }
  })
})
