import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  confirmDialog: vi.fn(),
  consumeGesture: vi.fn(),
  sendMessage: vi.fn(),
  chatState: {
    activeThreadId: 'thr_1' as string | null,
    route: 'chat'
  }
}))

vi.mock('../lib/confirm-dialog', () => ({
  confirmDialog: mocks.confirmDialog
}))

vi.mock('./app-sandbox-client', () => ({
  appSandboxApi: () => ({
    consumeGesture: mocks.consumeGesture,
    openExternal: vi.fn(),
    saveFile: vi.fn()
  })
}))

vi.mock('../store/chat-store', () => ({
  useChatStore: {
    getState: () => ({
      activeThreadId: mocks.chatState.activeThreadId,
      route: mocks.chatState.route,
      sendMessage: mocks.sendMessage
    })
  }
}))

import { sendAppFollowUp } from './app-surface-actions'

describe('sendAppFollowUp (H45)', () => {
  beforeEach(() => {
    mocks.confirmDialog.mockReset()
    mocks.consumeGesture.mockReset()
    mocks.sendMessage.mockReset()
    mocks.chatState.activeThreadId = 'thr_1'
    mocks.chatState.route = 'chat'
  })

  it('always requires explicit confirmation even when a gesture would succeed and shows the full prompt', async () => {
    mocks.consumeGesture.mockResolvedValue(true)
    mocks.confirmDialog.mockResolvedValue(true)
    mocks.sendMessage.mockResolvedValue(true)
    const fullPrompt = `${'A'.repeat(700)}\nHIDDEN_TAIL_COMMAND`

    const sent = await sendAppFollowUp({
      instanceId: 'inst_1',
      threadId: 'thr_1',
      prompt: fullPrompt,
      title: 'Demo App',
      appLabel: 'Demo'
    })

    expect(sent).toBe(true)
    expect(mocks.consumeGesture).not.toHaveBeenCalled()
    expect(mocks.confirmDialog).toHaveBeenCalledTimes(1)
    expect(mocks.confirmDialog.mock.calls[0]?.[1]).toBe(fullPrompt)
    expect(mocks.sendMessage).toHaveBeenCalledWith(fullPrompt, 'agent', {
      expectedThreadId: 'thr_1', isolatedComposerContexts: true
    })
  })

  it('shows the exact prompt up to the 8,000-char cap without 600-char truncation', async () => {
    mocks.confirmDialog.mockResolvedValue(false)
    const oversized = `${'x'.repeat(7_990)}TAIL_12345_EXTRA`

    const sent = await sendAppFollowUp({
      instanceId: 'inst_1',
      threadId: 'thr_1',
      prompt: oversized,
      appLabel: 'Demo'
    })

    expect(sent).toBe(false)
    const shown = mocks.confirmDialog.mock.calls[0]?.[1] as string
    expect(shown).toHaveLength(8_000)
    expect(shown).toBe(oversized.slice(0, 8_000))
    expect(mocks.sendMessage).not.toHaveBeenCalled()
  })

  it('aborts sending if the active thread or route changes during confirmation', async () => {
    mocks.confirmDialog.mockImplementationOnce(async () => {
      mocks.chatState.activeThreadId = 'thr_other'
      return true
    })

    const sent = await sendAppFollowUp({
      instanceId: 'inst_1',
      threadId: 'thr_1',
      prompt: 'Run command',
      appLabel: 'Demo'
    })

    expect(sent).toBe(false)
    expect(mocks.sendMessage).not.toHaveBeenCalled()
  })
})
