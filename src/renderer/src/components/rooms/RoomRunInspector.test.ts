import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  RoomMessage,
  RoomRunDetail,
  RoomRunItemsPage
} from '@shared/rooms-api'
import i18n from '../../i18n'
import { RoomRunInspector } from './RoomRunInspector'
import { RoomAgentSession } from './RoomAgentSession'
import { RoomMessageRunButton } from './RoomMessageRunButton'
import { RoomRunList } from './RoomRunList'
import { ConversationTurn } from '../chat/MessageTimeline'

const api = vi.hoisted(() => ({
  request: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  event: null as
  null | ((value: { streamId: string; events: unknown[] }) => void),
  error: null as null | ((value: { streamId: string; message: string }) => void)
}))
vi.mock('./rooms-client', async (original) => ({
  ...(await original<typeof import('./rooms-client')>()),
  roomsRequest: api.request
}))
vi.mock('./RoomMessageBody', () => ({
  RoomMessageBody: ({ body }: { body: string }) => createElement('p', {}, body)
}))
vi.mock('./useRoomEvents', () => ({
  subscribeRoomEvents: () => () => undefined
}))
vi.mock('../../agent/runtime-client', () => ({
  rendererRuntimeClient: {
    startSse: api.start,
    stopSse: api.stop,
    onSseEvent: (fn: typeof api.event) => {
      api.event = fn
      return () => {
        if (api.event === fn) api.event = null
      }
    },
    onSseError: (fn: typeof api.error) => {
      api.error = fn
      return () => {
        if (api.error === fn) api.error = null
      }
    },
    onSseOpen: () => () => undefined
  }
}))

const runDetail = (
  id = 'run-a',
  extra: Partial<RoomRunDetail['run']> = {}
): RoomRunDetail => ({
  run: {
    id,
    roomId: 'room',
    memberId: 'member',
    memberLabel: 'Saved member',
    phase: 'discussion',
    status: 'completed',
    attempt: 1,
    clientRequestId: 'request-' + id,
    input: 'Original requirement ' + id,
    attachmentIds: [],
    threadId: 'thread-' + id,
    turnId: 'turn-' + id,
    createdAt: '2026-09-13T10:00:00Z',
    updatedAt: '2026-09-13T10:00:00Z',
    ...extra
  },
  availability: { status: 'available' },
  eventsCursor: 'cursor-' + id
})
const item = (id: string, text = id, fields: Record<string, unknown> = {}): RoomRunItemsPage['items'][number] => ({
  id,
  threadId: 'thread-run-a',
  turnId: 'turn-run-a',
  role: 'assistant',
  kind: 'assistant_text',
  status: 'completed',
  createdAt: `2026-09-13T10:00:${id.padStart(2, '0')}Z`,
  text,
  ...fields
})
const page = (
  items: RoomRunItemsPage['items'],
  nextCursor?: string
): RoomRunItemsPage => ({
  items,
  nextCursor,
  hasMore: Boolean(nextCursor),
  itemBytes: 100,
  availability: { status: 'available' },
  eventsCursor: 'items-cursor'
})

describe('Rooms run inspector', () => {
  let renderer: ReactTestRenderer | undefined
  beforeEach(async () => {
    await i18n.changeLanguage('en')
    api.request
      .mockReset()
      .mockImplementation(async (path: string) =>
        path.endsWith('/items')
          ? page([item('20', 'Recorded response')], 'older')
          : runDetail(path.includes('run-b') ? 'run-b' : 'run-a')
      )
    api.start.mockReset().mockResolvedValue({ streamId: 'stream' })
    api.stop.mockReset().mockResolvedValue(true)
    api.event = null
    api.error = null
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('document', {
      hidden: false,
      documentElement: { dataset: {}, getAttribute: () => null }
    })
    vi.stubGlobal('window', {
      kunGui: { startSse: vi.fn() },
      setTimeout: () => 1,
      clearTimeout: () => undefined,
      setInterval: () => 1,
      clearInterval: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
      requestAnimationFrame: (fn: () => void) => {
        fn()
        return 1
      },
      cancelAnimationFrame: () => undefined,
      matchMedia: () => ({
        matches: false,
        media: '',
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined
      }),
      localStorage: {
        getItem: () => null,
        setItem: () => undefined,
        removeItem: () => undefined
      }
    })
  })
  afterEach(() => {
    if (renderer) act(() => renderer!.unmount())
    renderer = undefined
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const render = async (runId = 'run-a', active = true) => {
    await act(async () => {
      const element = createElement(RoomRunInspector, { roomId: 'room', runId, active })
      if (renderer) renderer.update(element)
      else renderer = create(element)
    })
  }
  const button = (text: string) =>
    renderer!.root
      .findAllByType('button')
      .find((value) => value.children.includes(text))!
  const texts = () => JSON.stringify(renderer!.toJSON())
  const turnBlockIds = () =>
    renderer!.root
      .findAllByType(ConversationTurn)
      .flatMap((node) =>
        (node.props.turn as { blocks: Array<{ id: string }> }).blocks.map(
          (block) => block.id
        )
      )
  const emit = async (kind: string, runId = 'run-a') => {
    const streamId = api.start.mock.calls.at(-1)![2]
    act(() =>
      api.event?.({
        streamId,
        events: [{ kind, roomId: 'room', runId, cursor: 'next' }]
      })
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
  }

  it('shows the request and reply as a read-only stream without execution controls', async () => {
    await render()
    // The loading and error fallbacks also contain the reply text, but neither renders Markdown.
    await act(async () => { await vi.dynamicImportSettled() })
    expect(texts()).toContain('Original requirement run-a')
    expect(renderer!.root.findAllByType('p').flatMap((node) => node.children)).toContain('Recorded response')
    expect(texts()).toContain('Read-only · follows the live conversation')
    expect(button('Open this run in Code')).toBeUndefined()
    expect(button('Allow')).toBeUndefined()
    expect(button('Deny')).toBeUndefined()
    expect(button('Submit answers')).toBeUndefined()
    expect(renderer!.root.findAllByType('input')).toHaveLength(0)
    expect(renderer!.root.findAllByType('textarea')).toHaveLength(0)
    expect(renderer!.root.findAllByType('select')).toHaveLength(0)
    expect(renderer!.root.findAllByType('form')).toHaveLength(0)
  })

  it('counts X attempts once in the private Agent session, separately from calls that never ran', async () => {
    await i18n.changeLanguage('zh')
    const detail = runDetail('run-a', { phase: 'conversation' })
    const items = ['ok', 'unverified', 'blocked'].flatMap((callId, index) => {
      const fields = { toolName: 'x_search_posts', callId }
      return [
        item(String(10 + 2 * index), '', { ...fields, kind: 'tool_call', arguments: { query: 'private-query' } }),
        item(String(11 + 2 * index), '', { ...fields, kind: 'tool_result', role: 'tool',
          isError: callId !== 'ok', output: { summary: 'private-result' },
          ...(callId === 'blocked' ? { meta: { toolCallSuppressed: true } } : {}) })
      ]
    })
    api.request.mockImplementation(async (path: string) => path.includes('/runs?')
      ? { runs: [detail.run] } : path.endsWith('/items') ? page(items) : detail)
    await act(async () => { renderer = create(createElement(RoomAgentSession, { roomId: 'room' })) })
    expect(turnBlockIds()).toHaveLength(3)
    expect(texts()).toContain('搜索 X 帖子（Grok CLI） × 2')
    expect(texts()).toContain('1 项未执行')
    expect(texts()).toContain('1 项失败')
    expect(texts()).not.toContain('private-')
  })

  it.each([
    ['x_search_posts', 'X posts (Grok CLI)', 'ok'],
    ['x_get_thread', 'X thread (Grok CLI)', 'failed'],
    ['x_get_user', 'X account (Grok CLI)', 'suppressed']
  ])('shows the %s source and actual outcome in run details', async (toolName, label, outcome) => {
    const fields = { toolName, callId: 'x1' }
    api.request.mockImplementation(async (path: string) => path.endsWith('/items') ? page([
      item('10', '', { ...fields, kind: 'tool_call', arguments: { query: 'private-query' } }),
      item('11', '', { ...fields, kind: 'tool_result', role: 'tool', isError: outcome !== 'ok',
        ...(outcome === 'suppressed' ? { id: 'item_x1_storm' } : {}), output: { message: 'private-result' } })
    ]) : runDetail())
    await render()
    expect(turnBlockIds()).toHaveLength(1)
    expect(texts()).toContain(label)
    expect(texts()).not.toContain('private-')
    if (outcome === 'failed') expect(texts()).toContain('Failed')
    if (outcome === 'suppressed') {
      expect(texts()).toContain('Not run')
      expect(texts()).not.toContain('Failed')
    }
  })

  it('shows running status with the blue running dot and keeps the read-only footer', async () => {
    api.request.mockImplementation(async (path: string) =>
      path.endsWith('/items')
        ? page([item('20', 'Recorded response')])
        : runDetail('run-a', { status: 'running', elapsedMs: 120_000 })
    )
    await render()
    expect(texts()).toContain('Running')
    expect(texts()).toContain('2m 0s')
    expect(texts()).toContain('Read-only · follows the live conversation')
  })

  it('switches between Process, Context and Usage tabs with real run metrics and no form inputs', async () => {
    api.request.mockImplementation(async (path: string) =>
      path.endsWith('/items')
        ? page([
            item('10', '', { kind: 'tool_call', toolName: 'web_search', callId: 'c1', arguments: { query: 'orca' } }),
            item('20', 'Recorded response')
          ])
        : {
            ...runDetail('run-a', {
              model: 'gpt-6.2-sol',
              elapsedMs: 24_000,
              usage: {
                promptTokens: 12_400,
                completionTokens: 600,
                totalTokens: 13_000,
                cacheHitRate: 0.81,
                turns: 1
              }
            }),
            workspaceRoot: '/Users/me/personal-workspace'
          }
    )
    await render()
    expect(texts()).toContain('12.4k')
    expect(texts()).toContain('81%')
    const tabs = renderer!.root.findAllByProps({ role: 'tab' })
    expect(tabs).toHaveLength(3)
    expect(tabs[0].props['aria-selected']).toBe(true)

    await act(async () => tabs[1].props.onClick())
    expect(tabs[1].props['aria-selected']).toBe(true)
    expect(texts()).toContain('/Users/me/personal-workspace')
    expect(texts()).toContain('Original requirement run-a')

    await act(async () => tabs[2].props.onClick())
    expect(tabs[2].props['aria-selected']).toBe(true)
    expect(texts()).toContain('12.4k')
    expect(texts()).toContain('600')
    expect(texts()).toContain('81%')
    expect(renderer!.root.findAllByType('input')).toHaveLength(0)
    expect(renderer!.root.findAllByType('form')).toHaveLength(0)
  })

  it('copies the visible transcript without issuing a write request', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await render()
    api.request.mockClear()
    await act(async () => button('Copy session record').props.onClick())
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(String(writeText.mock.calls[0][0])).toContain('Original requirement run-a')
    expect(String(writeText.mock.calls[0][0])).toContain('Recorded response')
    expect(api.request.mock.calls.every((call) => call[1] === 'GET')).toBe(true)
  })

  it('folds the process stream by default and re-expands it via the work meta row', async () => {
    api.request.mockImplementation(async (path: string) =>
      path.endsWith('/items')
        ? page([
            item('20', 'thinking', { kind: 'assistant_reasoning' }),
            item('30', 'final reply')
          ])
        : runDetail()
    )
    await render()
    expect(texts()).not.toContain('Thinking')
    expect(texts()).toContain('final reply')
    const metaRows = () =>
      renderer!.root.findAllByProps({ 'data-work-meta-row': 'true' })
    expect(metaRows()[0]!.props['aria-expanded']).toBe(false)
    await act(async () => metaRows()[0]!.props.onClick())
    expect(metaRows()[0]!.props['aria-expanded']).toBe(true)
    expect(texts()).toContain('Thinking')
    expect(turnBlockIds()).toEqual(expect.arrayContaining(['20', '30']))
    await act(async () => metaRows()[0]!.props.onClick())
    expect(texts()).not.toContain('Thinking')
    expect(api.request.mock.calls.every((call) => call[1] === 'GET')).toBe(true)
  })

  it('retains the selected run but stops its subscription while another drawer child is active', async () => {
    await render()
    const streamId = api.start.mock.calls[0][2]
    api.request.mockClear()
    await render('run-a', false)
    expect(api.stop).toHaveBeenCalledWith(streamId)
    expect(texts()).toContain('Recorded response')
    await render('run-a', true)
    expect(api.start).toHaveBeenCalledTimes(2)
    expect(api.start.mock.calls[1][3].runId).toBe('run-a')
    expect(api.request).not.toHaveBeenCalled()
  })

  it('keeps no-session availability visible without inventing a Code target', async () => {
    api.request.mockImplementation(async (path: string) =>
      path.endsWith('/items')
        ? page([])
        : {
            ...runDetail('run-a', {
              phase: 'triage',
              outcome: 'skipped',
              threadId: undefined,
              turnId: undefined
            }),
            availability: { status: 'no_session' }
          }
    )
    await render()
    expect(texts()).toContain('This run has no conversation session.')
    expect(texts()).toContain('Original requirement run-a')
    expect(texts()).toContain('Read-only · follows the live conversation')
  })

  it('ignores late replies and tears down the previous scoped subscription when the selection changes', async () => {
    await render()
    const oldStreamId = api.start.mock.calls[0][2]
    let resolveOld!: (value: RoomRunDetail) => void
    api.request.mockImplementation((path: string) =>
      path.endsWith('/items')
        ? Promise.resolve(page([item('20')]))
        : path.endsWith('/run-b')
          ? new Promise((resolve) => {
              resolveOld = resolve
            })
          : Promise.resolve(runDetail('run-a'))
    )
    await render('run-b')
    expect(api.stop).toHaveBeenCalledWith(oldStreamId)
    expect(api.start).toHaveBeenCalledTimes(1)
    await render('run-a')
    await act(async () => resolveOld(runDetail('run-b')))
    expect(texts()).toContain('Original requirement run-a')
    expect(texts()).not.toContain('Original requirement run-b')
    expect(api.start.mock.calls.at(-1)![3]).toMatchObject({
      scope: 'room-run',
      roomId: 'room',
      runId: 'run-a'
    })
  })

  it('merges live latest-page updates with loaded history and never responds to another run or cursor-only event', async () => {
    await render()
    api.request.mockImplementation(async (path: string) =>
      path.includes('cursor=older')
        ? page([item('10', 'Earlier output')])
        : path.endsWith('/items')
          ? page([item('20', 'Updated response'), item('30', 'New output')])
          : runDetail()
    )
    await act(async () => button('Load earlier process').props.onClick())
    vi.useFakeTimers()
    api.request.mockClear()
    await emit('run.cursor')
    await emit('run.items_changed', 'different-run')
    expect(api.request).not.toHaveBeenCalled()
    await emit('run.items_changed')
    expect(turnBlockIds()).toEqual(['10', '20', '30'])
    expect(texts()).toContain('New output')
  })

  it('retains every missing interval when multiple live pages have no overlap with retained items', async () => {
    await render()
    vi.useFakeTimers()
    api.request.mockResolvedValue(page([item('50')], 'middle'))
    await emit('run.items_changed')
    expect(button('Load missing process')).toBeDefined()
    api.request.mockResolvedValue(page([item('80')], 'newer-middle'))
    await emit('run.items_changed')
    api.request.mockResolvedValue(page([item('50'), item('60'), item('70')], 'middle'))
    await act(async () => button('Load missing process').props.onClick())
    expect(button('Load missing process')).toBeDefined()
    api.request.mockResolvedValue(page([item('20'), item('30'), item('40')], 'older'))
    await act(async () => button('Load missing process').props.onClick())
    expect(turnBlockIds()).toEqual(['20', '30', '40', '50', '60', '70', '80'])
    expect(button('Load missing process')).toBeUndefined()
  })

  it('retains original input when process loading fails instead of treating it as empty success', async () => {
    api.request.mockImplementation(async (path: string) => {
      if (path.endsWith('/items')) throw new Error('Process store unavailable')
      return runDetail()
    })
    await render()
    expect(texts()).toContain('Original requirement run-a')
    expect(texts()).toContain('Process store unavailable')
    expect(button('Refresh')).toBeDefined()
  })

  it('shows item-history unavailability and merges crossed detail/item snapshot cursors without skipping either replay gap', async () => {
    const encode = (revision: number, seq: number) =>
      btoa(JSON.stringify({ v: 1, id: 'run-a', revision, seq, availability: 'available' }))
    api.request.mockImplementation(async (path: string) =>
      path.endsWith('/items')
        ? {
            ...page([]),
            availability: { status: 'history_unavailable', reason: 'Recorded items removed' },
            eventsCursor: encode(9, 20)
          }
        : { ...runDetail(), eventsCursor: encode(3, 50) }
    )
    await render()
    expect(texts()).toContain('Recorded items removed')
    expect(texts()).not.toContain('No retained process items.')
    expect(JSON.parse(atob(api.start.mock.calls[0][3].cursor))).toMatchObject({
      revision: 3,
      seq: 20,
      id: 'run-a'
    })
  })

  it('replaces cached pages and explicitly resubscribes after a server replay reset', async () => {
    await render()
    vi.useFakeTimers()
    const originalStream = api.start.mock.calls[0][2]
    api.request.mockImplementation(async (path: string) =>
      path.endsWith('/items')
        ? page([item('10', 'Rebuilt output')])
        : runDetail()
    )
    await emit('run.reset')
    expect(api.stop).toHaveBeenCalledWith(originalStream)
    expect(api.start).toHaveBeenCalledTimes(2)
    expect(texts()).toContain('Rebuilt output')
    expect(texts()).not.toContain('Recorded response')
  })

  it('renders approval and input records without action controls and excludes private model-context items', async () => {
    const base = item('20')
    const items = [
      {
        ...base,
        id: 'approval',
        kind: 'approval',
        approvalId: 'approval',
        toolName: 'exec',
        summary: 'Run tests',
        status: 'pending'
      },
      {
        ...base,
        id: 'input',
        kind: 'user_input',
        inputId: 'input',
        prompt: 'Choose target',
        questions: [],
        status: 'pending'
      },
      {
        ...base,
        id: 'private',
        kind: 'model_context',
        text: 'Private context must be excluded'
      }
    ] as RoomRunItemsPage['items']
    api.request.mockImplementation(async (path: string) =>
      path.endsWith('/items') ? page(items) : runDetail()
    )
    await render()
    await act(async () =>
      renderer!.root
        .findAllByProps({ 'data-work-meta-row': 'true' })[0]!
        .props.onClick()
    )
    expect(texts()).toContain('Run tests')
    expect(
      renderer!.root
        .findAllByType(ConversationTurn)
        .flatMap((node) =>
          (node.props.turn as { blocks: Array<{ kind: string }> }).blocks.map(
            (block) => block.kind
          )
        )
    ).toEqual(expect.arrayContaining(['approval', 'user_input']))
    expect(texts()).not.toContain('Private context must be excluded')
    expect(button('Allow')).toBeUndefined()
    expect(button('Deny')).toBeUndefined()
    expect(button('Submit answers')).toBeUndefined()
    expect(renderer!.root.findAllByType('form')).toHaveLength(0)
  })

  it('loads the full record for truncated preview items and patches it in place', async () => {
    api.request.mockImplementation(async (path: string) => {
      if (path.includes('item_id=20&content_offset=6')) {
        return { ...page([]), content: { itemId: '20', field: 'text', text: 'last', offset: 6, totalChars: 10 } }
      }
      if (path.includes('item_id=20')) {
        return { ...page([]), content: { itemId: '20', field: 'text', text: 'first ', offset: 0, nextOffset: 6, totalChars: 10 } }
      }
      if (path.endsWith('/items')) {
        return page([item('20', 'long answer\n... [timeline truncated]')])
      }
      return runDetail()
    })
    await render()
    expect(texts()).toContain('timeline truncated')
    await act(async () => button('Read full recorded content').props.onClick())
    expect(api.request).toHaveBeenCalledWith(
      '/v1/rooms/room/runs/run-a/items?item_id=20&content_offset=0',
      'GET',
      undefined,
      expect.any(AbortSignal)
    )
    expect(api.request).toHaveBeenCalledWith(
      '/v1/rooms/room/runs/run-a/items?item_id=20&content_offset=6',
      'GET',
      undefined,
      expect.any(AbortSignal)
    )
    expect(texts()).toContain('first last')
    expect(texts()).not.toContain('timeline truncated')
    expect(button('Read full recorded content')).toBeUndefined()
  })

  it('uses originRunId directly and never guesses a historical run from member identity', async () => {
    const onRun = vi.fn()
    const message = {
      id: 'message',
      roomId: 'room',
      originRunId: 'original'
    } as RoomMessage
    await act(async () => {
      renderer = create(createElement(RoomMessageRunButton, { message, onRun }))
    })
    act(() => button('View Agent session').props.onClick())
    expect(onRun).toHaveBeenCalledWith('original')
    expect(api.request).not.toHaveBeenCalled()
    onRun.mockClear()
    api.request.mockResolvedValue({ unavailableReason: 'Original run missing' })
    act(() =>
      renderer!.update(
        createElement(RoomMessageRunButton, {
          message: { ...message, originRunId: undefined },
          onRun
        })
      )
    )
    await act(async () => button('View Agent session').props.onClick())
    expect(api.request).toHaveBeenCalledWith(
      '/v1/rooms/room/messages/message/run',
      'GET',
      undefined,
      expect.any(AbortSignal)
    )
    expect(onRun).not.toHaveBeenCalled()
    expect(texts()).toContain('Original run missing')
  })

  it('scopes member history to the selected topic and lists skipped, stale and failed attempts', async () => {
    api.request.mockResolvedValue({
      runs: [
        runDetail('skip', { outcome: 'skipped' }).run,
        runDetail('stale', { outcome: 'stale' }).run,
        runDetail('failed', { status: 'failed', error: 'Failed check' }).run
      ]
    })
    await act(async () => {
      renderer = create(
        createElement(RoomRunList, {
          roomId: 'room',
          memberId: 'member',
          rootRequestId: 'topic',
          onOpenRun: vi.fn()
        })
      )
    })
    expect(api.request).toHaveBeenCalledWith(
      '/v1/rooms/room/runs?limit=30&member_id=member&root_request_id=topic',
      'GET',
      undefined,
      expect.any(AbortSignal)
    )
    expect(texts()).toContain('No response needed')
    expect(texts()).toContain('Context changed')
    expect(texts()).toContain('Failed check')
  })
})
