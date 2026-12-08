import { describe, expect, it, vi } from 'vitest'
import type { AppSettingsV1, ClawImChannelV1, ClawImConversationV1 } from '../shared/app-settings'
import { createClawRuntime } from './claw-runtime'
import {
  buildChannel,
  buildConversation,
  buildModelProvider,
  buildSettings,
  mutableSettingsStore
} from './claw-runtime.test-support'

describe('ClawRuntime', () => {
  it('sets a Kun thread goal when the current IM thread has none', async () => {
    const settings = buildSettings()
    settings.claw.channels = [
      buildChannel({
        threadId: 'thr_goal',
        conversations: [buildConversation({ localThreadId: 'thr_goal' })]
      })
    ]
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async (_settingsArg: AppSettingsV1, path: string, init: { method?: string; body?: string }) => {
      if (path === '/v1/threads/thr_goal/goal' && init.method === 'GET') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({ goal: null })
        }
      }
      if (path === '/v1/threads/thr_goal/goal' && init.method === 'POST') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            goal: {
              threadId: 'thr_goal',
              objective: JSON.parse(init.body ?? '{}').objective,
              status: 'active',
              tokensUsed: 0
            }
          })
        }
      }
      return { ok: false, status: 404, body: '{}' }
    })
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })

    const changed = await (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: {
          text: string
          channel: ClawImChannelV1
          conversation: ClawImConversationV1
        }
      ) => Promise<string | null>
    }).handleIncomingImCommand(settings, {
      text: '/goal Finish document B',
      channel: settings.claw.channels[0],
      conversation: settings.claw.channels[0].conversations[0]
    })

    expect(changed).toContain('Finish document B')
    expect(runtimeRequest).toHaveBeenCalledWith(
      settings,
      '/v1/threads/thr_goal/goal',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ objective: 'Finish document B' }),
        signal: expect.any(AbortSignal)
      })
    )
  })

  it('stops the running turn in the current IM thread', async () => {
    const settings = buildSettings()
    settings.claw.channels = [
      buildChannel({
        threadId: 'thr_stop',
        conversations: [buildConversation({ localThreadId: 'thr_stop' })]
      })
    ]
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async (_settingsArg: AppSettingsV1, path: string, init: { method?: string; body?: string }) => {
      if (path === '/v1/threads/thr_stop' && init.method === 'GET') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            id: 'thr_stop',
            turns: [
              { id: 'turn_done', status: 'completed' },
              { id: 'turn_running', status: 'running' }
            ]
          })
        }
      }
      if (path === '/v1/threads/thr_stop/turns/turn_running/interrupt' && init.method === 'POST') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({ threadId: 'thr_stop', turnId: 'turn_running', status: 'aborted' })
        }
      }
      return { ok: false, status: 404, body: '{}' }
    })
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })

    const reply = await (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: {
          text: string
          channel: ClawImChannelV1
          conversation: ClawImConversationV1
        }
      ) => Promise<string | null>
    }).handleIncomingImCommand(settings, {
      text: '/stop',
      channel: settings.claw.channels[0],
      conversation: settings.claw.channels[0].conversations[0]
    })

    expect(reply).toContain('turn_running')
    expect(runtimeRequest).toHaveBeenCalledWith(
      settings,
      '/v1/threads/thr_stop/turns/turn_running/interrupt',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ discard: false }),
        signal: expect.any(AbortSignal)
      })
    )
  })

  it('returns a Kun-prefixed error when there is no running IM turn to stop', async () => {
    const settings = buildSettings()
    settings.claw.channels = [
      buildChannel({
        threadId: 'thr_stop',
        conversations: [buildConversation({ localThreadId: 'thr_stop' })]
      })
    ]
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        id: 'thr_stop',
        turns: [{ id: 'turn_done', status: 'completed' }]
      })
    }))
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })

    const reply = await (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: {
          text: string
          channel: ClawImChannelV1
          conversation: ClawImConversationV1
        }
      ) => Promise<string | null>
    }).handleIncomingImCommand(settings, {
      text: '/stop',
      channel: settings.claw.channels[0],
      conversation: settings.claw.channels[0].conversations[0]
    })

    expect(reply).toContain('[Kun]')
    expect(reply).toContain('no running task')
  })

  it('lists recent Kun threads for an incoming WeChat command', async () => {
    const settings = buildSettings()
    settings.claw.im.provider = 'weixin'
    settings.claw.im.recentThreadListLimit = 3
    settings.claw.channels = [
      buildChannel({
        provider: 'weixin',
        label: 'WeChat',
        threadId: 'thr_old',
        conversations: [
          buildConversation({ localThreadId: 'thr_old' }),
          buildConversation({ id: 'conv_2', chatId: 'oc_chat_b', localThreadId: 'thr_new' })
        ]
      })
    ]
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        threads: [
          {
            id: 'thr_new',
            title: '[Claw IM:WeChat] Document B',
            status: 'idle',
            updatedAt: '2026-06-03T00:00:00.000Z'
          },
          {
            id: 'thr_old',
            title: '[Claw IM:WeChat] Document A',
            status: 'idle',
            updatedAt: '2026-06-02T00:00:00.000Z'
          },
          {
            id: 'thr_other',
            title: 'Desktop chat',
            status: 'idle',
            updatedAt: '2026-06-04T00:00:00.000Z'
          }
        ]
      })
    }))
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })

    const reply = await (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: {
          text: string
          channel: ClawImChannelV1
          conversation: ClawImConversationV1
        }
      ) => Promise<string | null>
    }).handleIncomingImCommand(settings, {
      text: '/list-threads',
      channel: settings.claw.channels[0],
      conversation: settings.claw.channels[0].conversations[0]
    })

    expect(runtimeRequest).toHaveBeenCalledWith(
      settings,
      '/v1/threads?limit=3',
      expect.objectContaining({ method: 'GET', signal: expect.any(AbortSignal) })
    )
    expect(reply).toContain('Desktop chat')
    expect(reply).toContain('Document B')
    expect(reply).toContain('Document A')
  })

  it('switches the current WeChat conversation to a selected Kun thread', async () => {
    const settings = buildSettings()
    settings.claw.im.provider = 'weixin'
    settings.claw.channels = [
      buildChannel({
        provider: 'weixin',
        label: 'WeChat',
        threadId: 'thr_old',
        conversations: [
          buildConversation({ localThreadId: 'thr_old' }),
          buildConversation({ id: 'conv_2', chatId: 'oc_chat_b', localThreadId: 'thr_new' })
        ]
      })
    ]
    const { current, store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        threads: [
          {
            id: 'thr_old',
            title: '[Claw IM:WeChat] Document A',
            status: 'idle',
            updatedAt: '2026-06-02T00:00:00.000Z'
          },
          {
            id: 'thr_new',
            title: '[Claw IM:WeChat] Document B',
            status: 'idle',
            updatedAt: '2026-06-03T00:00:00.000Z'
          }
        ]
      })
    }))
    const notifyChannelActivity = vi.fn()
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined,
      notifyChannelActivity
    })

    const reply = await (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: {
          text: string
          channel: ClawImChannelV1
          conversation: ClawImConversationV1
          remoteSession: Pick<ClawImConversationV1, 'chatId' | 'senderId' | 'senderName'> & {
            messageId: string
            threadId: string
          }
        }
      ) => Promise<string | null>
    }).handleIncomingImCommand(settings, {
      text: '/switch 1',
      channel: settings.claw.channels[0],
      conversation: settings.claw.channels[0].conversations[0],
      remoteSession: {
        chatId: 'oc_chat_a',
        messageId: 'om_switch',
        threadId: '',
        senderId: 'ou_1',
        senderName: 'Alice'
      }
    })

    expect(reply).toContain('thr_new')
    expect(reply).toContain('also held by another IM chat')
    expect(current().claw.channels[0].threadId).toBe('thr_new')
    expect(current().claw.channels[0].conversations[0].localThreadId).toBe('thr_new')
    expect(current().claw.channels[0].conversations[0].latestMessageId).toBe('om_switch')
    expect(notifyChannelActivity).toHaveBeenCalledWith({ channelId: 'channel_1', threadId: 'thr_new' })
  })

  it('switches WeChat conversations by the number shown in the recent thread list', async () => {
    const settings = buildSettings()
    settings.claw.im.provider = 'weixin'
    settings.claw.im.recentThreadListLimit = 5
    settings.claw.channels = [
      buildChannel({
        provider: 'weixin',
        label: 'WeChat',
        threadId: 'thr_current',
        conversations: [buildConversation({ localThreadId: 'thr_current' })]
      })
    ]
    const { current, store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        threads: [
          { id: 'thr_current', title: 'New chat', status: 'idle', updatedAt: '2026-06-05T00:00:00.000Z' },
          { id: 'thr_two', title: '你好', status: 'idle', updatedAt: '2026-06-04T00:00:00.000Z' },
          { id: 'thr_three', title: 'mock retry success', status: 'idle', updatedAt: '2026-06-03T00:00:00.000Z' },
          { id: 'thr_four', title: '触发一次后台任务，睡眠 20s', status: 'idle', updatedAt: '2026-06-02T00:00:00.000Z' },
          { id: 'thr_five', title: '创建后台休眠任务并输出字符串', status: 'idle', updatedAt: '2026-06-01T00:00:00.000Z' }
        ]
      })
    }))
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })

    const reply = await (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: {
          text: string
          channel: ClawImChannelV1
          conversation: ClawImConversationV1
        }
      ) => Promise<string | null>
    }).handleIncomingImCommand(settings, {
      text: '/switch 4',
      channel: settings.claw.channels[0],
      conversation: settings.claw.channels[0].conversations[0]
    })

    expect(runtimeRequest).toHaveBeenCalledWith(
      settings,
      '/v1/threads?limit=5',
      expect.objectContaining({ method: 'GET', signal: expect.any(AbortSignal) })
    )
    expect(reply).toContain('thr_four')
    expect(current().claw.channels[0].threadId).toBe('thr_four')
    expect(current().claw.channels[0].conversations[0].localThreadId).toBe('thr_four')
  })

  it('does not switch WeChat conversations by thread title', async () => {
    const settings = buildSettings()
    settings.claw.im.provider = 'weixin'
    settings.claw.channels = [
      buildChannel({
        provider: 'weixin',
        label: 'WeChat',
        threadId: 'thr_old',
        conversations: [buildConversation({ localThreadId: 'thr_old' })]
      })
    ]
    const { current, store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        threads: [
          {
            id: 'thr_new',
            title: '[Claw IM:WeChat] Document B',
            status: 'idle',
            updatedAt: '2026-06-03T00:00:00.000Z'
          }
        ]
      })
    }))
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })

    const reply = await (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: {
          text: string
          channel: ClawImChannelV1
          conversation: ClawImConversationV1
        }
      ) => Promise<string | null>
    }).handleIncomingImCommand(settings, {
      text: '/switch Document B',
      channel: settings.claw.channels[0],
      conversation: settings.claw.channels[0].conversations[0]
    })

    expect(reply).toContain('[Kun]')
    expect(reply).toContain('Could not find')
    expect(current().claw.channels[0].threadId).toBe('thr_old')
    expect(store.patch).not.toHaveBeenCalled()
  })

  it('does not report switch success when no IM channel can persist the selection', async () => {
    const settings = buildSettings()
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        threads: [
          {
            id: 'thr_new',
            title: 'Document B',
            status: 'idle',
            updatedAt: '2026-06-03T00:00:00.000Z'
          }
        ]
      })
    }))
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })

    const reply = await (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: { text: string }
      ) => Promise<string | null>
    }).handleIncomingImCommand(settings, { text: '/switch 1' })

    expect(reply).toContain('[Kun]')
    expect(reply).not.toContain('Switched')
    expect(store.patch).not.toHaveBeenCalled()
  })

  it('bases Feishu conversation workspaces on the configured Claw workspace', () => {
    const settings = buildSettings()
    settings.claw.im.workspaceRoot = '/tmp/claw-default'
    const channel: ClawImChannelV1 = {
      id: 'channel_1',
      provider: 'feishu' as const,
      label: 'Phone',
      enabled: true,
      model: 'auto',
      threadId: '',
      workspaceRoot: '',
      agentProfile: {
        name: 'kun',
        description: '',
        identity: '',
        personality: '',
        userContext: '',
        replyRules: ''
      },
      conversations: [],
      createdAt: '2026-06-02T00:00:00.000Z',
      updatedAt: '2026-06-02T00:00:00.000Z'
    }
    settings.claw.channels = [channel]
    const runtime = createClawRuntime({
      store: { load: vi.fn(async () => settings), patch: vi.fn(async () => settings) } as never,
      runtimeRequest: vi.fn() as never,
      logError: () => undefined
    })

    const root = (runtime as unknown as {
      resolveIncomingWorkspaceRoot: (
        settingsArg: AppSettingsV1,
        channelArg: typeof channel,
        conversationArg: undefined,
        remoteSessionArg: { chatId: string; threadId: string }
      ) => string
    }).resolveIncomingWorkspaceRoot(settings, channel, undefined, {
      chatId: 'oc_chat_a',
      threadId: ''
    })

    expect(root).toBe('/tmp/claw-default/conversations/oc_chat_a')
  })

})

describe('ClawRuntime', () => {
  it('replaces a missing configured IM thread before starting a new inbound turn', async () => {
    const settings = buildSettings()
    const logError = vi.fn()
    const onTurnStarted = vi.fn()
    const runtimeRequest = vi.fn(async (_settings, path, init) => {
      if (path === '/v1/threads/thr_missing/turns') {
        return {
          ok: false,
          status: 404,
          body: JSON.stringify({ code: 'not_found', message: 'thread not found: thr_missing' })
        }
      }
      if (path === '/v1/threads') {
        return { ok: true, status: 200, body: JSON.stringify({ id: 'thr_replacement' }) }
      }
      if (path === '/v1/threads/thr_replacement' && init?.method === 'PATCH') {
        return { ok: true, status: 200, body: '{}' }
      }
      if (path === '/v1/threads/thr_replacement/turns') {
        return {
          ok: true,
          status: 202,
          body: JSON.stringify({ threadId: 'thr_replacement', turnId: 'turn_replacement' })
        }
      }
      if (path === '/v1/threads/thr_replacement' && init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            id: 'thr_replacement',
            status: 'idle',
            turns: [
              {
                id: 'turn_replacement',
                status: 'completed',
                items: [{ kind: 'assistant_text', text: 'recovered reply' }]
              }
            ]
          })
        }
      }
      throw new Error(`unexpected path ${path}`)
    })
    const runtime = createClawRuntime({
      store: { load: vi.fn(async () => settings), patch: vi.fn(async () => settings) } as never,
      runtimeRequest,
      logError
    })

    const result = await (runtime as unknown as {
      runPrompt: (
        settingsArg: AppSettingsV1,
        options: {
          prompt: string
          title: string
          workspaceRoot: string
          model: string
          mode: 'agent' | 'plan'
          waitForResult: boolean
          responseTimeoutMs: number
          source: 'task' | 'im'
          threadId?: string
          onTurnStarted?: (payload: { threadId: string; turnId: string }) => Promise<void> | void
        }
      ) => Promise<{ ok: boolean; threadId?: string; turnId?: string; text?: string }>
    }).runPrompt(settings, {
      prompt: 'hello',
      title: 'demo',
      workspaceRoot: '/tmp/workspace',
      model: 'auto',
      mode: 'agent',
      waitForResult: true,
      responseTimeoutMs: 2_000,
      source: 'im',
      threadId: 'thr_missing',
      onTurnStarted
    })

    expect(result).toMatchObject({
      ok: true,
      threadId: 'thr_replacement',
      turnId: 'turn_replacement',
      text: 'recovered reply'
    })
    expect(onTurnStarted).toHaveBeenCalledWith({
      threadId: 'thr_replacement',
      turnId: 'turn_replacement'
    })
    expect(logError).toHaveBeenCalledWith(
      'claw-runtime',
      'Configured IM thread was missing; creating a replacement thread.',
      expect.objectContaining({ threadId: 'thr_missing', source: 'im' })
    )
  })

  it('handles Feishu /new locally by clearing the mapped IM thread', async () => {
    const settings = buildSettings()
    settings.claw.im.enabled = true
    const conversation = buildConversation()
    settings.claw.channels = [buildChannel({ conversations: [conversation] })]
    const { current, store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn()
    const send = vi.fn(async () => ({ messageId: 'om_sent' }))
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })
    ;(runtime as unknown as { feishuChannels: Map<string, { send: typeof send }> })
      .feishuChannels
      .set('channel_1', { send })

    await (runtime as unknown as {
      handleFeishuMessage: (channelId: string, message: {
        chatId: string
        messageId: string
        threadId?: string
        senderId: string
        senderName?: string
        chatType: 'p2p' | 'group'
        mentionedBot: boolean
        mentionAll: boolean
        content: string
        rawContentType: string
        mentions: unknown[]
      }) => Promise<void>
    }).handleFeishuMessage('channel_1', {
      chatId: 'oc_chat_a',
      messageId: 'om_inbound',
      senderId: 'ou_1',
      senderName: 'Alice',
      chatType: 'p2p',
      mentionedBot: false,
      mentionAll: false,
      content: '/new',
      rawContentType: 'text',
      mentions: []
    })

    expect(runtimeRequest).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith(
      'oc_chat_a',
      { markdown: '[Kun] Started a new topic. The next message will create a fresh local conversation.' },
      { replyTo: 'om_inbound', replyInThread: false }
    )
    expect(current().claw.channels[0].threadId).toBe('')
    expect(current().claw.channels[0].conversations[0].localThreadId).toBe('')
    expect(current().claw.channels[0].remoteSession?.messageId).toBe('om_inbound')
  })

  it('handles Feishu model commands locally for the current IM conversation', async () => {
    const settings = buildSettings()
    settings.claw.im.enabled = true
    settings.claw.channels = [buildChannel()]
    const { current, store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn()
    const send = vi.fn(async () => ({ messageId: 'om_sent' }))
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })
    ;(runtime as unknown as { feishuChannels: Map<string, { send: typeof send }> })
      .feishuChannels
      .set('channel_1', { send })

    await (runtime as unknown as {
      handleFeishuMessage: (channelId: string, message: {
        chatId: string
        messageId: string
        senderId: string
        senderName?: string
        chatType: 'p2p' | 'group'
        mentionedBot: boolean
        mentionAll: boolean
        content: string
        rawContentType: string
        mentions: unknown[]
      }) => Promise<void>
    }).handleFeishuMessage('channel_1', {
      chatId: 'oc_chat_a',
      messageId: 'om_inbound',
      senderId: 'ou_1',
      senderName: 'Alice',
      chatType: 'p2p',
      mentionedBot: false,
      mentionAll: false,
      content: '-model 2',
      rawContentType: 'text',
      mentions: []
    })

    expect(runtimeRequest).not.toHaveBeenCalled()
    expect(current().claw.channels[0].model).toBe('auto')
    expect(current().claw.channels[0].conversations[0]).toMatchObject({
      chatId: 'oc_chat_a',
      providerId: 'deepseek',
      model: 'deepseek-v4-pro'
    })
    expect(send).toHaveBeenCalledWith(
      'oc_chat_a',
      { markdown: '[Kun] Claw IM model switched to `deepseek-v4-pro` with provider `deepseek`.' },
      { replyTo: 'om_inbound', replyInThread: false }
    )
  })

  it('lists models with numbers and switches by model number', async () => {
    const settings = buildSettings()
    settings.claw.im.enabled = true
    settings.provider.providers = [
      buildModelProvider({ id: 'minimax-a', name: 'MiniMax A', models: ['MiniMax-M3'] }),
      buildModelProvider({ id: 'minimax', name: 'MiniMax', models: ['MiniMax-M2.7', 'MiniMax-M3'] })
    ]
    settings.claw.channels = [buildChannel({ providerId: 'minimax', model: 'MiniMax-M2.7' })]
    const { current, store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn()
    const send = vi.fn(async () => ({ messageId: 'om_sent' }))
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })
    ;(runtime as unknown as { feishuChannels: Map<string, { send: typeof send }> })
      .feishuChannels
      .set('channel_1', { send })
    const handleFeishuMessage = (content: string, messageId: string): Promise<void> =>
      (runtime as unknown as {
        handleFeishuMessage: (channelId: string, message: {
          chatId: string
          messageId: string
          senderId: string
          senderName?: string
          chatType: 'p2p' | 'group'
          mentionedBot: boolean
          mentionAll: boolean
          content: string
          rawContentType: string
          mentions: unknown[]
        }) => Promise<void>
      }).handleFeishuMessage('channel_1', {
        chatId: 'oc_chat_a',
        messageId,
        senderId: 'ou_1',
        senderName: 'Alice',
        chatType: 'p2p',
        mentionedBot: false,
        mentionAll: false,
        content,
        rawContentType: 'text',
        mentions: []
      })

    await handleFeishuMessage('/list-model', 'om_model_list')
    expect(send).toHaveBeenLastCalledWith(
      'oc_chat_a',
      { markdown: expect.stringContaining('Available models:') },
      { replyTo: 'om_model_list', replyInThread: false }
    )
    const modelListCall = send.mock.calls[send.mock.calls.length - 1] as unknown as [
      string,
      { markdown?: string },
      Record<string, unknown>
    ]
    const modelList = modelListCall[1].markdown ?? ''
    expect(modelList).toContain('`MiniMax-M3` · provider `minimax-a`')
    const minimaxEntry = modelList.match(/(\d+)\.\s+`MiniMax-M3`[^\n]*provider `minimax`/)
    expect(minimaxEntry).not.toBeNull()

    await handleFeishuMessage('/model MiniMax-M3', 'om_model_name_switch')
    expect(current().claw.channels[0]).toMatchObject({
      providerId: 'minimax',
      model: 'MiniMax-M2.7'
    })
    expect(send).toHaveBeenLastCalledWith(
      'oc_chat_a',
      { markdown: expect.stringContaining('[Kun] Invalid model number `MiniMax-M3`.') },
      { replyTo: 'om_model_name_switch', replyInThread: false }
    )

    await handleFeishuMessage(`/model ${minimaxEntry![1]}`, 'om_model_switch')
    expect(current().claw.channels[0]).toMatchObject({
      providerId: 'minimax',
      model: 'MiniMax-M2.7'
    })
    expect(current().claw.channels[0].conversations[0]).toMatchObject({
      chatId: 'oc_chat_a',
      providerId: 'minimax',
      model: 'MiniMax-M3'
    })
    expect(send).toHaveBeenLastCalledWith(
      'oc_chat_a',
      { markdown: '[Kun] Claw IM model switched to `MiniMax-M3` with provider `minimax`.' },
      { replyTo: 'om_model_switch', replyInThread: false }
    )
  })

  it('uses the current IM provider when starting an agent turn', async () => {
    const settings = buildSettings()
    settings.claw.im.enabled = true
    settings.claw.im.responseTimeoutMs = 2_000
    settings.provider.providers = [
      ...settings.provider.providers,
      buildModelProvider()
    ]
    settings.claw.channels = [buildChannel({
      providerId: 'minimax',
      model: 'MiniMax-M3',
      threadId: 'thr_minimax',
      conversations: [buildConversation({ localThreadId: 'thr_minimax' })]
    })]
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async (requestSettings: AppSettingsV1, path, init) => {
      expect(requestSettings.agents.kun.providerId).toBe('minimax')
      expect(requestSettings.agents.kun.model).toBe('MiniMax-M3')
      if (path === '/v1/threads/thr_minimax/turns' && init?.method === 'POST') {
        const body = JSON.parse(init?.body ?? '{}') as { model?: string }
        expect(body.model).toBe('MiniMax-M3')
        return { ok: true, status: 202, body: JSON.stringify({ threadId: 'thr_minimax', turnId: 'turn_minimax' }) }
      }
      if (path === '/v1/threads/thr_minimax' && init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            id: 'thr_minimax',
            status: 'idle',
            turns: [
              {
                id: 'turn_minimax',
                status: 'completed',
                items: [{ kind: 'assistant_text', text: 'hello from minimax' }]
              }
            ]
          })
        }
      }
      throw new Error(`unexpected path ${path}`)
    })
    const send = vi.fn(async () => ({ messageId: 'om_sent' }))
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })
    ;(runtime as unknown as { feishuChannels: Map<string, { send: typeof send }> })
      .feishuChannels
      .set('channel_1', { send })

    await (runtime as unknown as {
      handleFeishuMessage: (channelId: string, message: {
        chatId: string
        messageId: string
        senderId: string
        senderName?: string
        chatType: 'p2p' | 'group'
        mentionedBot: boolean
        mentionAll: boolean
        content: string
        rawContentType: string
        mentions: unknown[]
      }) => Promise<void>
    }).handleFeishuMessage('channel_1', {
      chatId: 'oc_chat_a',
      messageId: 'om_inbound',
      senderId: 'ou_1',
      senderName: 'Alice',
      chatType: 'p2p',
      mentionedBot: false,
      mentionAll: false,
      content: 'hello',
      rawContentType: 'text',
      mentions: []
    })

    expect(send).toHaveBeenCalledWith(
      'oc_chat_a',
      { markdown: 'hello from minimax' },
      { replyTo: 'om_inbound', replyInThread: false }
    )
  })

  it('falls back to the first provider model when the stored IM model was removed', async () => {
    const settings = buildSettings()
    settings.claw.im.enabled = true
    settings.claw.im.responseTimeoutMs = 2_000
    settings.provider.providers = [
      ...settings.provider.providers,
      buildModelProvider({ models: ['MiniMax-M2.7'] })
    ]
    settings.claw.channels = [buildChannel({
      providerId: 'minimax',
      model: 'MiniMax-M3',
      threadId: 'thr_minimax',
      conversations: [buildConversation({ localThreadId: 'thr_minimax' })]
    })]
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async (requestSettings: AppSettingsV1, path, init) => {
      expect(requestSettings.agents.kun.providerId).toBe('minimax')
      expect(requestSettings.agents.kun.model).toBe('MiniMax-M2.7')
      if (path === '/v1/threads/thr_minimax/turns' && init?.method === 'POST') {
        const body = JSON.parse(init?.body ?? '{}') as { model?: string }
        expect(body.model).toBe('MiniMax-M2.7')
        return { ok: true, status: 202, body: JSON.stringify({ threadId: 'thr_minimax', turnId: 'turn_minimax' }) }
      }
      if (path === '/v1/threads/thr_minimax' && init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            id: 'thr_minimax',
            status: 'idle',
            turns: [
              {
                id: 'turn_minimax',
                status: 'completed',
                items: [{ kind: 'assistant_text', text: 'hello from fallback model' }]
              }
            ]
          })
        }
      }
      throw new Error(`unexpected path ${path}`)
    })
    const send = vi.fn(async () => ({ messageId: 'om_sent' }))
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })
    ;(runtime as unknown as { feishuChannels: Map<string, { send: typeof send }> })
      .feishuChannels
      .set('channel_1', { send })

    await (runtime as unknown as {
      handleFeishuMessage: (channelId: string, message: {
        chatId: string
        messageId: string
        senderId: string
        senderName?: string
        chatType: 'p2p' | 'group'
        mentionedBot: boolean
        mentionAll: boolean
        content: string
        rawContentType: string
        mentions: unknown[]
      }) => Promise<void>
    }).handleFeishuMessage('channel_1', {
      chatId: 'oc_chat_a',
      messageId: 'om_inbound',
      senderId: 'ou_1',
      senderName: 'Alice',
      chatType: 'p2p',
      mentionedBot: false,
      mentionAll: false,
      content: 'hello',
      rawContentType: 'text',
      mentions: []
    })

    expect(send).toHaveBeenCalledWith(
      'oc_chat_a',
      { markdown: 'hello from fallback model' },
      { replyTo: 'om_inbound', replyInThread: false }
    )
  })

})
