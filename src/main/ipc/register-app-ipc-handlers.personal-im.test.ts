import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  handlers, registerOptions, resetAppIpcHandlerTestState, trustedWorkbenchFixture
} from './register-app-ipc-handlers.test-support'
import { registerAppRuntimeIpcHandlers } from './register-app-runtime-ipc-handlers'

vi.mock('../main-window', () => ({ trustedWorkbenchRendererUrl: () => 'http://127.0.0.1:5173/index.html' }))

function fixture() {
  const { getMainWindow, trustedEvent } = trustedWorkbenchFixture()
  const handle = vi.fn(async () => ({ status: 'qr', attemptId: 'a1', url: 'https://t.me/bot?start=kun_1', expiresAt: 1, interval: 3 }))
  registerAppRuntimeIpcHandlers(registerOptions({
    getMainWindow,
    getClawRuntime: () => ({ personalIm: { handle } } as never)
  }))
  return { invoke: (payload: unknown) => handlers.get('personal-agent:im')!(trustedEvent, payload), handle }
}

describe('personal-agent:im IPC validation', () => {
  beforeEach(() => {
    resetAppIpcHandlerTestState()
  })

  it('accepts direct Feishu/WeChat start and Telegram startTelegram requests', async () => {
    const { invoke, handle } = fixture()
    const feishuCard = 'direct_feishu_11111111-2222-3333-4444-555555555555'
    await invoke({ action: 'start', roomId: 'room-1', cardId: feishuCard, isLark: true })
    expect(handle).toHaveBeenLastCalledWith({ action: 'start', roomId: 'room-1', cardId: feishuCard, isLark: true })

    const telegramCard = 'direct_telegram_11111111-2222-3333-4444-555555555555'
    const botToken = '123456:' + 'x'.repeat(35)
    await invoke({ action: 'startTelegram', roomId: 'room-1', cardId: telegramCard, botToken })
    expect(handle).toHaveBeenLastCalledWith({ action: 'startTelegram', roomId: 'room-1', cardId: telegramCard, botToken })
  })

  it('rejects mismatched Telegram actions and malformed tokens without leaking the token', async () => {
    const { invoke, handle } = fixture()
    const telegramCard = 'direct_telegram_11111111-2222-3333-4444-555555555555'
    await expect(invoke({ action: 'start', roomId: 'room-1', cardId: telegramCard })).rejects.toThrow('Invalid personal-agent:im request')

    const secret = 'bad-token-SECRET-99999'
    const rejection = await invoke({ action: 'startTelegram', roomId: 'room-1', cardId: telegramCard, botToken: secret }).catch((error: unknown) => error)
    expect(rejection).toBeInstanceOf(Error)
    expect((rejection as Error).message).toBe('Invalid personal-agent:im request')
    expect((rejection as Error).message).not.toContain(secret)

    await expect(invoke({
      action: 'startTelegram',
      roomId: 'room-1',
      cardId: 'direct_feishu_11111111-2222-3333-4444-555555555555',
      botToken: '123456:' + 'x'.repeat(35)
    })).rejects.toThrow('Invalid personal-agent:im request')
    expect(handle).not.toHaveBeenCalled()
  })
})
