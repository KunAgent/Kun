import { describe, expect, it, vi } from 'vitest'
import { KUN_DEFAULT_AGENT_ID as participantAgentId } from '../../contracts/agent-identities.js'
import type { ThreadStore } from '../../ports/thread-store.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { bindRoomPeerStore } from '../../rooms/room-peer-store-binding.js'
import type { RoomStore } from '../../rooms/room-store.js'
import type { XGrokService } from '../../x-search/x-grok-service.js'
import { buildXGrokToolProvider } from './x-grok-tool-provider.js'

const query = '帮我看看最近有什么比较火的x的帖子呢'
const empty = { summary: 'No posts yet', posts: [], citations: [], profile: null }
const url = 'https://x.com/i/web/status/1234567890'
const post = { url: 'https://twitter.com/xai/status/1234567890?s=20', author: 'xai',
  text: 'Literal }{ and "quotes" \\ { in a post', publishedAt: null }
const result = { ...empty, summary: 'Latest', posts: [post], citations: [url] }
const sequence = `${JSON.stringify(empty)}\n\n${JSON.stringify(result)}`
const retry = { type: 'result', subtype: 'error_max_structured_output_retries', is_error: true,
  stopReason: 'end_turn', structuredOutput: null, text: sequence, result: sequence,
  structuredOutputError: 'model output was not valid JSON: trailing characters at line 1 column 124' }

function fixture(response: unknown, connected = true) {
  const service = { isConnected: () => connected, query: vi.fn(async () => JSON.stringify(response)) }
  const threads = { getMetadata: async () => ({ roomContext: { kind: 'conversation', roomId: 'room',
    memberId: 'member', participantAgentId, blockedProviderIds: [] },
    turns: [{ id: 'turn', status: 'running', clientSurface: 'gui' }] }) } as unknown as ThreadStore
  bindRoomPeerStore(threads, { get: async () => ({ value: { conversationKind: 'user_agent',
    members: [{ id: 'member', enabled: true, participantAgentId }] } }) } as unknown as RoomStore)
  const context: ToolHostContext = { roomAgent: true, roomParticipantAgentId: participantAgentId,
    roomStepKind: 'conversation', clientSurface: 'gui', threadId: 'thread', turnId: 'turn', workspace: '/tmp',
    sandboxMode: 'danger-full-access', approvalPolicy: 'auto', approvalReviewer: 'user',
    activeToolCallId: 'call', abortSignal: new AbortController().signal, awaitApproval: vi.fn() }
  const { tools } = buildXGrokToolProvider(service as unknown as XGrokService, threads)
  const [search, thread, user] = tools
  return { tools, search, thread, user, context, service }
}

describe('X (Grok CLI) in a desktop Xiao Kun conversation', () => {
  it('recovers the final sourced result of Grok 1.0.112 without a second CLI invocation', async () => {
    const { search, context, service } = fixture(retry)
    expect(search.shouldAdvertise?.(context)).toBe(true)
    expect(search.inputSchema).toMatchObject({ properties: { limit: { type: 'integer', minimum: 1, maximum: 20 } } })
    expect(await search.execute({ query, sort: 'top', limit: '10' }, context)).toEqual({ output: {
      ...result, posts: [{ ...post, url }], source: 'grok_x_search' } })
    expect(service.query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(JSON.stringify({ query, sort: 'top', limit: 10 })),
      expect.any(Object), context.abortSignal)
  })

  it.each([
    { structured_output: result }, { structuredOutput: result, text: 'ignored' }, result,
    { result: '```json\n' + JSON.stringify(result) + '\n```' }, { text: JSON.stringify(result) },
    { ...retry, text: undefined }, { ...retry, text: `${sequence}\n${JSON.stringify(result, null, 2)}` }
  ])('keeps sourced results across supported CLI variants %#', async (response) => {
    const { search, context } = fixture(response)
    expect(await search.execute({ query }, context)).toMatchObject({ output: { citations: [url], posts: [{ url }] } })
  })

  it.each([
    { ...retry, text: `${sequence}\n${JSON.stringify(empty)}` }, { ...retry, text: sequence + '\n{' },
    { ...retry, text: sequence + ' prose' }, { ...retry, text: 'prefix ' + sequence },
    { ...retry, text: '{bad}\n' + sequence }, { ...retry, text: JSON.stringify({ nested: result }) },
    { ...retry, stopReason: 'max_tokens' }, { ...retry, subtype: 'error_authentication' },
    { is_error: true, structuredOutput: result }, { thought: JSON.stringify(result) },
    { ...retry, text: `${sequence}\n${JSON.stringify({ ...result, unexpected: true })}` },
    { ...empty, posts: [{ ...post, url: 'https://x.com.evil.test/a/status/1234567890' }],
      citations: ['https://x.com@evil.test/a/status/1234567890', 'https://x.com/explore'] }
  ])('rejects unsourced, malformed or unrelated failure outputs %#', async (response) => {
    const { search, context } = fixture(response)
    expect(await search.execute({ query }, context)).toMatchObject({ isError: true, output: { code: 'unverified_result' } })
  })

  it('still requires the requested thread root and exact profile on retries', async () => {
    const { thread, user, context } = fixture(retry)
    expect(await thread.execute({ url_or_id: '1234567890' }, context)).toMatchObject({ output: { citations: [url] } })
    expect(await thread.execute({ url_or_id: '1234567891' }, context)).toMatchObject({ isError: true })
    expect(await user.execute({ handle: '@xai' }, context)).toMatchObject({ isError: true })
  })

  it('retains integer and result bounds for quoted limits', async () => {
    const { search, context, service } = fixture({ ...result, posts: [post, post] })
    for (const limit of ['', '0', '1.5', '21', '1e1', -1, 0, 21, null, true]) {
      expect(await search.execute({ query, limit }, context)).toMatchObject({ isError: true, output: { code: 'invalid_request' } })
    }
    expect(service.query).not.toHaveBeenCalled()
    expect(await search.execute({ query, limit: '1' }, context)).toMatchObject({ output: { posts: [{ url }] } })
  })

  it('does not advertise disconnected X tools or execute outside the permitted desktop room', async () => {
    const { tools, context, service } = fixture(result)
    expect(fixture(result, false).tools.every((tool) => !tool.shouldAdvertise?.(context))).toBe(true)
    for (const restriction of [{ roomPeer: true }, { imContext: true }, { blockedProviderIds: ['x-grok'] },
      { roomParticipantAgentId: 'other' }, { harnessId: 'codex' }]) {
      const restricted = { ...context, ...restriction }
      for (const tool of tools) {
        expect(tool.shouldAdvertise?.(restricted)).toBe(false)
        expect(await tool.execute({ query }, restricted)).toMatchObject({ isError: true, output: { code: 'invalid_context' } })
      }
    }
    expect(service.query).not.toHaveBeenCalled()
  })
})
