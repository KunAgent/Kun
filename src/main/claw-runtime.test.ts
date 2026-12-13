import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettingsV1, ClawImChannelV1, ClawImConversationV1 } from '../shared/app-settings'
import { createClawRuntime } from './claw-runtime'
import {
  createDeferredCloseHandle,
  feishuSenderLabel,
  finalAssistantReplyText,
  IM_COMPLETED_NO_TEXT_REPLY,
  imCompletionReplyForPush,
  subscribeRuntimeThreadEvents,
  type ThreadDetailJson,
  type TurnItemJson
} from './claw-runtime-helpers'
import {
  buildChannel,
  buildConversation,
  buildModelProvider,
  buildSettings,
  mutableSettingsStore,
  privateCommand
} from './claw-runtime.test-support'

describe('ClawRuntime', () => {
  it('returns help and starts a new topic for IM commands', async () => {
    const settings = buildSettings()
    settings.claw.im.provider = 'weixin'
    settings.claw.im.secret = 'test-secret'
    settings.claw.channels = [
      buildChannel({
        provider: 'weixin',
        label: 'WeChat',
        threadId: 'thr_old',
        conversations: [
          buildConversation({ localThreadId: 'thr_old', senderId: 'oc_chat_a' }),
          buildConversation({ id: 'conv_2', chatId: 'oc_chat_b', localThreadId: 'thr_new' })
        ]
      })
    ]
    const { current, store } = mutableSettingsStore(settings)
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: vi.fn() as never,
      logError: () => undefined
    })
    const handle = (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: {
          text: string
          channel: ClawImChannelV1
          conversation: ClawImConversationV1
        }
      ) => Promise<string | null>
    }).handleIncomingImCommand.bind(runtime)

    const help = await handle(settings, {
      text: '/help',
      ...privateCommand(settings.claw.channels[0])
    })
    expect(help).toContain('/list-skills')
    expect(help).toContain('/list-mcp')
    expect(help).toContain('/list-goal')
    expect(help).toContain('/goal')
    expect(help).toContain('/stop')
    expect(help).toContain('/new')

    const reply = await handle(settings, {
      text: '/new',
      ...privateCommand(settings.claw.channels[0])
    })
    expect(reply).toContain('new topic')
    expect(current().claw.channels[0].threadId).toBe('')
    expect(current().claw.channels[0].conversations[0].localThreadId).toBe('')
  })

  it('lists available Kun skills for an incoming IM command', async () => {
    const settings = buildSettings()
    settings.claw.channels = [buildChannel({ conversations: [buildConversation()] })]
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        enabled: true,
        skills: [
          {
            id: 'documents',
            name: 'Documents',
            description: 'Create and edit documents',
            source: 'global'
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
    }).handleIncomingImCommand(settings, { text: '/list-skills', ...privateCommand(settings.claw.channels[0]) })

    expect(runtimeRequest).toHaveBeenCalledWith(
      settings,
      '/v1/skills',
      expect.objectContaining({ method: 'GET', signal: expect.any(AbortSignal) })
    )
    expect(reply).toContain('documents')
    expect(reply).toContain('Documents')
  })

  it('lists Kun MCP servers for an incoming IM command', async () => {
    const settings = buildSettings()
    settings.claw.channels = [buildChannel({ conversations: [buildConversation()] })]
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        mcpServers: [
          {
            id: 'github',
            enabled: true,
            available: true,
            status: 'connected',
            transport: 'stdio',
            toolCount: 12
          },
          {
            id: 'docs',
            enabled: true,
            available: false,
            status: 'error',
            transport: 'http',
            toolCount: 0,
            lastError: 'connect failed'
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
    }).handleIncomingImCommand(settings, { text: '/list-mcp', ...privateCommand(settings.claw.channels[0]) })

    expect(runtimeRequest).toHaveBeenCalledWith(
      settings,
      '/v1/runtime/tools',
      expect.objectContaining({ method: 'GET', signal: expect.any(AbortSignal) })
    )
    expect(reply).toContain('github')
    expect(reply).toContain('12 tools')
    expect(reply).toContain('docs')
    expect(reply).toContain('connect failed')
  })

  it('shows the current Kun thread workspace for an incoming IM command', async () => {
    const settings = buildSettings()
    settings.claw.channels = [
      buildChannel({
        threadId: 'thr_workspace',
        conversations: [buildConversation({ localThreadId: 'thr_workspace' })]
      })
    ]
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        id: 'thr_workspace',
        workspace: '/tmp/workspace/conversations/oc_chat_a',
        turns: []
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
      text: '/pwd',
      ...privateCommand(settings.claw.channels[0])
    })

    expect(runtimeRequest).toHaveBeenCalledWith(
      settings,
      '/v1/threads/thr_workspace',
      expect.objectContaining({ method: 'GET', signal: expect.any(AbortSignal) })
    )
    expect(reply).toContain('/tmp/workspace/conversations/oc_chat_a')
  })

  it('does not reuse the channel thread for a different incoming IM conversation', async () => {
    const settings = buildSettings()
    settings.claw.channels = [
      buildChannel({
        threadId: 'thr_old_chat',
        conversations: [buildConversation({ chatId: 'oc_chat_a', localThreadId: 'thr_old_chat' })]
      })
    ]
    const { store } = mutableSettingsStore(settings)
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: vi.fn() as never,
      logError: () => undefined
    })

    const reply = await (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: {
          text: string
          channel: ClawImChannelV1
          remoteSession: Pick<ClawImConversationV1, 'chatId' | 'senderId' | 'senderName'> & {
            messageId: string
            threadId: string
          }
        }
      ) => Promise<string | null>
    }).handleIncomingImCommand(settings, {
      text: '/current',
      channel: settings.claw.channels[0],
      remoteSession: {
        chatId: 'oc_chat_b',
        messageId: 'om_current',
        threadId: '',
        senderId: 'ou_2',
        senderName: 'Bob'
      }
    })

    expect(reply).toContain('[Kun]')
    expect(reply).toContain('not connected')
  })

  it('shows current Kun thread token usage with provider and model for an incoming IM command', async () => {
    const settings = buildSettings()
    settings.provider.providers = [buildModelProvider()]
    settings.claw.channels = [
      buildChannel({
        providerId: 'minimax',
        model: 'MiniMax-M3',
        threadId: 'thr_usage',
        conversations: [buildConversation({ localThreadId: 'thr_usage' })]
      })
    ]
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        group_by: 'thread',
        buckets: [
          {
            thread_id: 'thr_usage',
            input_tokens: 123,
            output_tokens: 45,
            reasoning_tokens: 0,
            cached_tokens: 20,
            cache_miss_tokens: 105,
            total_tokens: 168,
            cost_usd: 0.00123,
            cost_cny: 0.0089,
            turns: 3,
            last_turn_cache_hit_rate: null,
            last_turn_cacheable_hit_rate: null,
            last_turn_total_input_hit_rate: null,
            last_cache_miss_reasons: [],
            last_cache_suggestions: []
          }
        ],
        totals: {
          input_tokens: 123,
          output_tokens: 45,
          reasoning_tokens: 0,
          cached_tokens: 20,
          cache_miss_tokens: 105,
          total_tokens: 168,
          cost_usd: 0.00123,
          cost_cny: 0.0089,
          cache_savings_usd: 0,
          cache_savings_cny: 0,
          token_economy_savings_tokens: 0,
          token_economy_savings_usd: 0,
          token_economy_savings_cny: 0,
          turns: 3,
          thread_count: 1,
          cache_hit_rate: null
        }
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
      text: '/usage',
      ...privateCommand(settings.claw.channels[0])
    })

    expect(runtimeRequest).toHaveBeenCalledWith(
      settings,
      '/v1/usage?group_by=thread&thread_id=thr_usage',
      expect.objectContaining({ method: 'GET', signal: expect.any(AbortSignal) })
    )
    expect(reply).toContain('minimax')
    expect(reply).toContain('MiniMax-M3')
    expect(reply).toContain('total 168')
    expect(reply).toContain('input 123')
    expect(reply).toContain('output 45')
  })

  it('redacts untrusted runtime errors from IM commands', async () => {
    const settings = buildSettings()
    settings.claw.channels = [buildChannel({ conversations: [buildConversation()] })]
    const { store } = mutableSettingsStore(settings)
    const runtimeRequest = vi.fn(async () => ({
      ok: false,
      status: 503,
      body: JSON.stringify({ message: 'runtime is offline' })
    }))
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: () => undefined
    })

    const reply = await (runtime as unknown as {
      handleIncomingImCommandSafely: (
        settingsArg: AppSettingsV1,
        input: { text: string }
      ) => Promise<string | null>
    }).handleIncomingImCommandSafely(settings, { text: '/list-threads', ...privateCommand(settings.claw.channels[0]) })

    expect(runtimeRequest).toHaveBeenCalled()
    expect(reply).toBe('[Kun] Command failed. Check permissions on the desktop.')
  })

  it('prefixes successful IM slash command replies as Kun system messages', async () => {
    const settings = buildSettings()
    const { store } = mutableSettingsStore(settings)
    const runtime = createClawRuntime({
      store: store as never,
      runtimeRequest: vi.fn() as never,
      logError: () => undefined
    })

    const reply = await (runtime as unknown as {
      handleIncomingImCommandSafely: (
        settingsArg: AppSettingsV1,
        input: { text: string }
      ) => Promise<string | null>
    }).handleIncomingImCommandSafely(settings, { text: '/help' })

    expect(reply).toMatch(/^\[Kun\] /)
    expect(reply).toContain('/list-threads')
  })

  it('shows the current Kun thread goal for an IM list-goal command', async () => {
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
          body: JSON.stringify({
            goal: {
              threadId: 'thr_goal',
              objective: 'Read document A',
              status: 'active',
              tokensUsed: 12
            }
          })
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
    const handle = (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: {
          text: string
          channel: ClawImChannelV1
          conversation: ClawImConversationV1
        }
      ) => Promise<string | null>
    }).handleIncomingImCommand.bind(runtime)

    const shown = await handle(settings, {
      text: '/list-goal',
      ...privateCommand(settings.claw.channels[0])
    })
    expect(shown).toContain('Read document A')
  })

  it('rejects empty and duplicate Kun thread goals for IM commands', async () => {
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
          body: JSON.stringify({
            goal: {
              threadId: 'thr_goal',
              objective: 'Read document A',
              status: 'active',
              tokensUsed: 12
            }
          })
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
    const handle = (runtime as unknown as {
      handleIncomingImCommand: (
        settingsArg: AppSettingsV1,
        input: {
          text: string
          channel: ClawImChannelV1
          conversation: ClawImConversationV1
        }
      ) => Promise<string | null>
    }).handleIncomingImCommand.bind(runtime)

    const empty = await handle(settings, {
      text: '/goal   ',
      ...privateCommand(settings.claw.channels[0])
    })
    expect(empty).toContain('[Kun]')
    expect(empty).toContain('requires an objective')

    const changed = await handle(settings, {
      text: '/goal Finish document B',
      ...privateCommand(settings.claw.channels[0])
    })
    expect(changed).toContain('already has a goal')
    expect(changed).toContain('[Kun]')
    expect(changed).toContain('Read document A')
    expect(runtimeRequest.mock.calls.some(([, path, init]) =>
      path === '/v1/threads/thr_goal/goal' && init.method === 'POST'
    )).toBe(false)
  })

})

describe('claw-runtime helpers', () => {
  describe('createDeferredCloseHandle', () => {
    it('closes a subscription that resolves after the caller already closed', async () => {
      let resolveSetup!: (handle: { close: () => void }) => void
      const setup = new Promise<{ close: () => void }>((resolve) => {
        resolveSetup = resolve
      })
      const close = vi.fn()
      const handle = createDeferredCloseHandle(setup, vi.fn())

      handle.close()
      resolveSetup({ close })
      await setup
      await Promise.resolve()

      expect(close).toHaveBeenCalledTimes(1)
    })
  })

  // Global fetch mock for subscribeRuntimeThreadEvents
  const originalFetch = globalThis.fetch
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn()
    globalThis.fetch = fetchMock as unknown as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  describe('finalAssistantReplyText', () => {
    it('returns the concluding text that follows the last tool activity', () => {
      const detail = singleTurnDetail([
        { kind: 'assistant_text', text: '我的计划：先读文件，再修改' },
        { kind: 'tool_call' },
        { kind: 'tool_result' },
        { kind: 'assistant_text', text: '已完成：结果是 42' }
      ])
      expect(finalAssistantReplyText(detail, { turnId: 'turn_1' })).toBe('已完成：结果是 42')
    })

    it('skips the pre-tool plan when the turn ends without concluding text', () => {
      // The exact bug: the model narrates a plan as text, performs the work
      // through tools, and stops without a final message. The plan must not
      // be mistaken for the result.
      const detail = singleTurnDetail([
        { kind: 'assistant_reasoning', text: '正在思考……' },
        { kind: 'assistant_text', text: '我的计划：先读文件，再修改' },
        { kind: 'tool_call' },
        { kind: 'tool_result' }
      ])
      expect(finalAssistantReplyText(detail, { turnId: 'turn_1' })).toBe('')
    })

    it('never treats reasoning as the reply', () => {
      const detail = singleTurnDetail([
        { kind: 'assistant_reasoning', text: '思考：结论应该是 X' },
        { kind: 'tool_call' },
        { kind: 'tool_result' },
        { kind: 'assistant_reasoning', text: '结束思考：已经完整完成 X' }
      ])
      expect(finalAssistantReplyText(detail, { turnId: 'turn_1' })).toBe('')
    })

    it('returns the last message for a pure chat turn with no tools', () => {
      const detail = singleTurnDetail([
        { kind: 'assistant_text', text: '第一段' },
        { kind: 'assistant_text', text: '最终答案' }
      ])
      expect(finalAssistantReplyText(detail, { turnId: 'turn_1' })).toBe('最终答案')
    })

    it('scopes extraction to the requested turn and ignores earlier turns', () => {
      const detail: ThreadDetailJson = {
        turns: [
          { id: 'turn_prev', status: 'completed', items: [{ kind: 'assistant_text', text: '旧回复' }] },
          { id: 'turn_cur', status: 'completed', items: [{ kind: 'tool_call' }, { kind: 'tool_result' }] }
        ]
      }
      expect(finalAssistantReplyText(detail, { turnId: 'turn_cur' })).toBe('')
      expect(finalAssistantReplyText(detail, { turnId: 'turn_prev' })).toBe('旧回复')
    })
  })

  describe('imCompletionReplyForPush', () => {
    it('is the plain completion note when no files were produced', () => {
      expect(imCompletionReplyForPush([])).toBe(IM_COMPLETED_NO_TEXT_REPLY)
    })

    it('lists generated file names so they can be retrieved later', () => {
      const reply = imCompletionReplyForPush([
        { path: '/w/a.md', fileName: 'a.md' },
        { path: '/w/b.png', fileName: 'b.png' }
      ])
      expect(reply).toContain('a.md')
      expect(reply).toContain('b.png')
    })
  })

  describe('feishuSenderLabel', () => {
    it('falls back when sender fields are missing', () => {
      expect(feishuSenderLabel({} as Parameters<typeof feishuSenderLabel>[0])).toBe('feishu-user')
    })

    it('prefers senderName over senderId', () => {
      expect(feishuSenderLabel({
        senderName: ' Alice ',
        senderId: 'ou_123'
      } as Parameters<typeof feishuSenderLabel>[0])).toBe('Alice')
    })
  })

  function singleTurnDetail(items: TurnItemJson[]): ThreadDetailJson {
    return { turns: [{ id: 'turn_1', status: 'completed', items }] }
  }

  describe('subscribeRuntimeThreadEvents', () => {
    it('opens /v1/threads/{id}/events?since_seq=0 with auth headers on first connect', async () => {
      const ac = new AbortController()
      fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }))
      await subscribeRuntimeThreadEvents({
        baseUrl: 'http://127.0.0.1:18788',
        threadId: 'thr_1',
        headers: { Authorization: 'Bearer x' },
        onEvent: vi.fn(),
        signal: ac.signal
      })
      // First fetch should include since_seq=0
      const url = fetchMock.mock.calls[0][0] as URL
      expect(url.toString()).toContain('/v1/threads/thr_1/events')
      expect(url.searchParams.get('since_seq')).toBe('0')
      const init = fetchMock.mock.calls[0][1] as RequestInit
      expect(init.headers).toMatchObject({ Authorization: 'Bearer x', Accept: 'text/event-stream' })
    })

    it('reconnects with exponential backoff (750ms → 5s) on 5xx', async () => {
      vi.useFakeTimers()
      try {
        const ac = new AbortController()
        // 第一次 5xx,后续提供多个 mock 让重连循环稳定跑
        fetchMock
          .mockResolvedValueOnce(new Response('', { status: 503 }))
          .mockResolvedValue(new Response('', { status: 503 }))
        const onEvent = vi.fn()
        const handle = await subscribeRuntimeThreadEvents({
          baseUrl: 'http://127.0.0.1:18788',
          threadId: 'thr_1',
          headers: {},
          onEvent,
          signal: ac.signal
        })
        // 等 750ms 后 fetch 应当被再次调用
        await vi.advanceTimersByTimeAsync(800)
        expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2)
        ac.abort()
        handle.close()
      } finally {
        vi.useRealTimers()
      }
    })

    it('stops reconnecting on 4xx (except 408/429)', async () => {
      const ac = new AbortController()
      fetchMock.mockResolvedValueOnce(new Response('', { status: 401 }))
      await subscribeRuntimeThreadEvents({
        baseUrl: 'http://127.0.0.1:18788',
        threadId: 'thr_1',
        headers: {},
        onEvent: vi.fn(),
        signal: ac.signal,
        logError: vi.fn()
      })
      // 等 1s,确认只调一次 fetch
      await new Promise((r) => setTimeout(r, 50))
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })
  })
})
