// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentIdentity, Room, RoomRunSteps } from '@shared/rooms-api'
import type { AgentMemoryCandidate } from '../../../../../kun/src/agents/agent-memory-capture-types'
import { MemoryRecord } from '../../../../../kun/src/contracts/memory'
import i18n from '../../i18n'
import { AgentMemoryPanel } from './AgentMemoryPanel'
import { MemoryToolsHost } from './MemoryPanelTools'
import { KUN_DEFAULT_AGENT_ID } from '@shared/rooms-api'
import { RoomAutomationsPanel } from './RoomAutomationsPanel'
import { RoomDirectEmptyWelcome } from './RoomDirectEmptyWelcome'
import { RoomInlineMemoryBar } from './RoomInlineMemoryBar'
import { RoomTurnMemoryPill } from './RoomTurnMemoryPill'

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  resource: vi.fn(),
  refresh: vi.fn(),
  stepsData: undefined as RoomRunSteps | undefined
}))

vi.mock('./rooms-client', () => ({
  roomsRequest: mocks.request,
  roomRequestId: () => 'req-1',
  roomPath: (id: string) => `/v1/rooms/${id}`,
  roomsClient: {
    setRoomReminderPaused: vi.fn(),
    cancelRoomReminder: vi.fn()
  }
}))
vi.mock('./agent-client', () => ({
  agentPath: (id: string) => `/v1/agents/${id}`,
  useAgentResource: mocks.resource
}))
vi.mock('./useRoomRunSteps', () => ({
  useRoomRunSteps: () => ({ data: mocks.stepsData })
}))
vi.mock('./RoomAvatar', () => ({
  RoomAvatar: ({ label }: { label: string }) => createElement('span', { className: 'avatar-mock' }, label)
}))
vi.mock('./RoomMessageBody', () => ({
  RoomMessageBody: ({ body }: { body: string }) => createElement('p', {}, body)
}))

let host: HTMLDivElement
let root: Root

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  mocks.stepsData = undefined
  await i18n.changeLanguage('en')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Small Kun Companion UX (Phase 2 & 3)', () => {
  it('surfaces inline memory pill under completed replies and lets users expand and correct a memory', async () => {
    const mem = MemoryRecord.parse({
      id: 'mem-1',
      content: 'Prefer pnpm over npm.',
      type: 'preference',
      scope: 'user',
      revision: 2,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      agentContext: { schemaVersion: 1, agentId: 'agent-1', sourceConversationId: 'room-1', shared: true, locked: true },
      sources: [],
      history: []
    })
    mocks.stepsData = {
      run: { id: 'run-1', status: 'completed' },
      participantAgentId: 'agent-1',
      truncated: false,
      availability: { status: 'available' },
      memoryReceipt: {
        version: 1,
        state: 'prepared-input',
        preparedAt: '2026-12-07T00:00:00Z',
        inputHash: 'hash',
        entries: [{ memoryId: 'mem-1', revision: 2, fingerprint: 'a'.repeat(64), sourceIds: [] }]
      },
      steps: []
    }
    mocks.request.mockResolvedValue({ memory: mem, fingerprint: 'a'.repeat(64) })

    const onOpenMemory = vi.fn()
    await act(async () => {
      root.render(createElement(RoomTurnMemoryPill, { roomId: 'room-1', runId: 'run-1', onOpenMemory }))
    })
    const pill = host.querySelector<HTMLButtonElement>('.room-turn-memory-pill')!
    expect(pill.textContent).toContain('Used 1 of your memories')

    await act(async () => { pill.click() })
    expect(mocks.request).toHaveBeenCalledWith('/v1/agents/agent-1/memories/mem-1')
    expect(host.textContent).toContain('Prefer pnpm over npm.')
    act(() => host.querySelector<HTMLButtonElement>('.room-turn-memory-journal')!.click())
    expect(onOpenMemory).toHaveBeenCalledOnce()
  })

  it('lets users tweak and save a pending memory inline before skipping the original candidate', async () => {
    const candidate: AgentMemoryCandidate = {
      id: 'cand-1',
      phase: 'candidate',
      participantAgentId: 'agent-1',
      roomId: 'room-1',
      rootRequestId: 'root-1',
      status: 'pending',
      action: 'create',
      runId: 'run-1',
      sourceMessageIds: [],
      captureScope: { conversationId: 'room-1' },
      reason: 'new preference',
      candidate: {
        content: 'Keep updates short.',
        type: 'preference',
        confidence: 0.9,
        importance: 0.7,
        observedAt: '2026-12-07T00:00:00Z',
        tags: [],
        sources: []
      }
    }
    mocks.request.mockResolvedValue({})
    const onUpdated = vi.fn()
    const onOpenReview = vi.fn()

    await act(async () => {
      root.render(createElement(RoomInlineMemoryBar, {
        agentId: 'agent-1',
        roomId: 'room-1',
        candidates: [{ candidate, revision: 1 }, { candidate: { ...candidate, id: 'cand-2' }, revision: 0 }],
        onUpdated,
        onOpenReview
      }))
    })
    expect(host.textContent).toContain('Keep updates short.')
    const tweakBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Tweak'))!
    act(() => { tweakBtn.click() })
    const textarea = host.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Keep updates concise and bulleted.')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const saveBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Save'))!
    await act(async () => { saveBtn.click() })

    expect(mocks.request).toHaveBeenNthCalledWith(1, '/v1/agents/agent-1/memories', 'POST', {
      clientRequestId: 'req-1',
      conversationId: 'room-1',
      content: 'Keep updates concise and bulleted.',
      type: 'preference'
    })
    expect(mocks.request).toHaveBeenNthCalledWith(2, '/v1/agents/agent-1/memory-candidates/cand-1/decision', 'POST', {
      expectedRevision: 1,
      decision: 'skip',
      clientRequestId: 'req-1'
    })
    expect(onUpdated).toHaveBeenCalledOnce()

    act(() => host.querySelector<HTMLButtonElement>('.direct-memory-bar-actions .is-link')!.click())
    expect(onOpenReview).toHaveBeenCalledOnce()
  })

  it('keeps the four Kun pages visible and puts dismissible tools in the workbench header', async () => {
    await i18n.changeLanguage('zh')
    mocks.resource.mockReturnValue({ data: { memories: [], available: true }, error: '', refresh: mocks.refresh })
    const header = document.createElement('div')
    document.body.append(header)
    try {
      await act(async () => root.render(createElement(MemoryToolsHost.Provider, { value: header },
        createElement(AgentMemoryPanel, {
          agentId: KUN_DEFAULT_AGENT_ID, roomId: 'room-1', active: true, pendingCount: 2, onSource: vi.fn(),
          agent: { id: KUN_DEFAULT_AGENT_ID, name: '小 Kun' } as AgentIdentity
        }))))
      expect([...host.querySelectorAll('nav button')].map((item) => item.textContent)).toEqual(['记忆', 'Code 学习', '待确认2', '默契'])
      const tools = header.querySelector('details')!
      const trigger = tools.querySelector('summary')!
      trigger.click()
      expect(tools.open).toBe(true)
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      expect(tools.open).toBe(false)
      trigger.click()
      host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      expect(tools.open).toBe(false)
      trigger.click()
      await act(async () => tools.querySelector('button')!.click())
      expect(tools.open).toBe(false)
      expect(host.querySelector('h2')?.textContent).toBe('历史')
      expect(mocks.resource).toHaveBeenLastCalledWith(`/v1/agents/${KUN_DEFAULT_AGENT_ID}/memories?include_deleted=true`, true)
    } finally {
      header.remove()
    }
  })

  it('supports Quick-Teach memory creation and inline Soul style chip editing in AgentMemoryPanel', async () => {
    const agent: AgentIdentity = {
      schemaVersion: 1,
      id: 'agent-1',
      name: '小 Kun',
      title: 'Personal assistant',
      instructions: '',
      defaultRole: 'coordinator',
      presetId: 'general',
      workbench: { code: 'confirm', work: 'read', maxActiveTasks: 3 },
      memory: { readEnabled: true, captureEnabled: true },
      revision: 4,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z'
    }
    mocks.resource.mockReturnValue({ data: { memories: [], available: true }, error: '', refresh: mocks.refresh })
    mocks.request.mockResolvedValue({ agent })

    const onAgentUpdated = vi.fn()
    await act(async () => {
      root.render(createElement(AgentMemoryPanel, {
        agentId: 'agent-1',
        roomId: 'room-1',
        agent,
        active: true,
        pendingCount: 2,
        onSource: vi.fn(),
        onAgentUpdated
      }))
    })
    const teachArea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Teach a quick memory or preference"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(teachArea, 'Use Chinese for status reports')
      teachArea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const form = host.querySelector('form.memory-quick-teach')!
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(mocks.request).toHaveBeenCalledWith('/v1/agents/agent-1/memories', 'POST', {
      clientRequestId: 'req-1',
      conversationId: 'room-1',
      content: 'Use Chinese for status reports',
      type: 'preference',
      shared: true
    })

    const kind = host.querySelector<HTMLSelectElement>('form.memory-quick-teach select')!
    await act(async () => {
      kind.value = 'decision'
      kind.dispatchEvent(new Event('change', { bubbles: true }))
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(teachArea, 'Review before launch')
      teachArea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(form.querySelector('input[type=checkbox]')).toBeNull()
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(mocks.request).toHaveBeenLastCalledWith('/v1/agents/agent-1/memories', 'POST', expect.objectContaining({
      conversationId: 'room-1', content: 'Review before launch', type: 'decision', shared: false
    }))

    const soulTab = [...host.querySelectorAll<HTMLButtonElement>('nav.memory-section-tabs button')].find((b) => b.textContent?.includes('Soul'))!
    act(() => { soulTab.click() })
    const chip = host.querySelector<HTMLButtonElement>('.agent-soul-chip')!
    act(() => { chip.click() })
    const saveBtn = host.querySelector<HTMLButtonElement>('.agent-soul-footer button')!
    await act(async () => { saveBtn.click() })
    expect(mocks.request).toHaveBeenLastCalledWith('/v1/agents/agent-1', 'PATCH', expect.objectContaining({
      expectedRevision: 4,
      instructions: expect.stringContaining('- Lead with clear conclusions')
    }))
    expect(onAgentUpdated).toHaveBeenCalledOnce()
  })

  it('enables preset daily routines with Look Around and shows warm empty welcome cards', async () => {
    const room = {
      id: 'room-1',
      name: '小 Kun',
      conversationKind: 'user_agent',
      members: [{ id: 'm1', displayName: '小 Kun', participantAgentId: 'agent-1' }],
      repositories: []
    } as unknown as Room
    mocks.resource.mockReturnValue({ data: { reminders: [], triggers: [] }, error: '', refresh: mocks.refresh })
    mocks.request.mockResolvedValue({ ok: true })

    await act(async () => {
      root.render(createElement(RoomAutomationsPanel, { room, active: true, onPatrol: vi.fn() }))
    })
    const enableBtn = host.querySelector<HTMLButtonElement>('.rooms-routine-preset-btn')!
    await act(async () => { enableBtn.click() })
    expect(mocks.request).toHaveBeenCalledWith('/v1/rooms/room-1/reminders', 'POST', expect.objectContaining({
      lookAround: true,
      recurrence: { kind: 'daily', localTime: '09:00' }
    }))

    const onOpenMemory = vi.fn()
    const onOpenAutomations = vi.fn()
    await act(async () => {
      root.render(createElement(RoomDirectEmptyWelcome, {
        room,
        setupPending: false,
        isExternal: false,
        memoryCount: 7,
        onSkipSetup: vi.fn(),
        onOpenMemory,
        onOpenAutomations,
        onConnectProject: vi.fn()
      }))
    })
    expect(host.textContent).toContain('Remembers 7 of your habits & notes')
    const cards = host.querySelectorAll<HTMLButtonElement>('.direct-welcome-card')
    expect(cards).toHaveLength(3)
    act(() => { cards[0].click() })
    act(() => { cards[1].click() })
    expect(onOpenMemory).toHaveBeenCalledOnce()
    expect(onOpenAutomations).toHaveBeenCalledOnce()
  })

  it('collapses existing memory into a switchable word-diff comparison, renders inline code, and shows a post-save receipt', async () => {
    const updateCandidate: AgentMemoryCandidate = {
      id: 'cand-upd',
      phase: 'candidate',
      participantAgentId: 'agent-1',
      roomId: 'room-1',
      rootRequestId: 'root-1',
      status: 'pending',
      action: 'update',
      targetId: 'mem-1',
      runId: 'run-1',
      sourceMessageIds: [],
      candidate: {
        content: 'Store image at `~/Library/Kun/restore` and note deleting it discards saved state.',
        type: 'fact',
        confidence: 0.9,
        importance: 0.7,
        observedAt: new Date().toISOString(),
        tags: [],
        sources: []
      }
    }
    const target = {
      content: 'Store image at ~/Library/Kun/restore and note deleting it requires re-downloading.',
      fingerprint: 'b'.repeat(64),
      disabled: false
    }
    mocks.request.mockResolvedValue({})
    const onOpenMemory = vi.fn()
    const rerenderEmpty = vi.fn(() => {
      root.render(createElement(RoomInlineMemoryBar, {
        agentId: 'agent-1',
        roomId: 'room-1',
        workspaceLabel: 'Kun',
        candidates: [],
        onUpdated: vi.fn(),
        onOpenReview: vi.fn(),
        onOpenMemory
      }))
    })

    await act(async () => {
      root.render(createElement(RoomInlineMemoryBar, {
        agentId: 'agent-1',
        roomId: 'room-1',
        workspaceLabel: 'Kun',
        candidates: [{ candidate: updateCandidate, revision: 2, target }],
        onUpdated: rerenderEmpty,
        onOpenReview: vi.fn(),
        onOpenMemory
      }))
    })

    // Default collapsed state highlights additions, formats inline code, uses kubai sparkles, and hides raw old copy.
    expect(host.querySelector('[data-kubai-icon="sparkles"]')).not.toBeNull()
    expect(host.querySelector('code.direct-memory-code')?.textContent).toBe('~/Library/Kun/restore')
    expect(host.querySelector('ins.direct-memory-diff-add')?.textContent).toContain('discards')
    expect(host.textContent).not.toContain('requires re-downloading')
    expect(host.textContent).toContain('Project · Kun')

    // Expand side-by-side comparison and switch to inline diff.
    act(() => {
      host.querySelector<HTMLButtonElement>('.direct-memory-bar-compare-toggle')!.click()
    })
    expect(host.querySelector('.direct-memory-bar-grid')).not.toBeNull()
    expect(host.querySelector('del.direct-memory-diff-del')?.textContent).toContain('re-downloading')
    const inlineTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
      b.textContent?.includes('Inline diff')
    )!
    act(() => { inlineTab.click() })
    expect(host.querySelector('.direct-memory-diff-col.is-inline')).not.toBeNull()
    expect(host.querySelector('del.direct-memory-diff-del')).not.toBeNull()
    expect(host.querySelector('ins.direct-memory-diff-add')).not.toBeNull()

    // Approve update and verify transient receipt pill opens memory journal.
    const approveBtn = host.querySelector<HTMLButtonElement>('.direct-memory-bar-actions button.is-primary')!
    await act(async () => { approveBtn.click() })
    expect(mocks.request).toHaveBeenCalledWith('/v1/agents/agent-1/memory-candidates/cand-upd/decision', 'POST', {
      expectedRevision: 2,
      decision: 'allow',
      expectedTargetFingerprint: 'b'.repeat(64),
      clientRequestId: 'req-1'
    })
    expect(host.querySelector('.direct-memory-receipt.is-saved')).not.toBeNull()
    act(() => {
      host.querySelector<HTMLButtonElement>('.direct-memory-receipt-pill')!.click()
    })
    expect(onOpenMemory).toHaveBeenCalledOnce()
  })

  it('supports preference scope toggle, reset suggestion, and keyboard shortcuts when editing inline', async () => {
    const prefCandidate: AgentMemoryCandidate = {
      id: 'cand-pref',
      phase: 'candidate',
      participantAgentId: 'agent-1',
      roomId: 'room-1',
      rootRequestId: 'root-1',
      status: 'pending',
      action: 'create',
      runId: 'run-1',
      sourceMessageIds: [],
      captureScope: { conversationId: 'room-1' },
      candidate: {
        content: 'Answer in Chinese.',
        type: 'preference',
        confidence: 0.9,
        importance: 0.7,
        observedAt: '2026-12-07T00:00:00Z',
        tags: [],
        sources: []
      }
    }
    mocks.request.mockResolvedValue({})
    await act(async () => {
      root.render(createElement(RoomInlineMemoryBar, {
        agentId: 'agent-1',
        roomId: 'room-1',
        candidates: [{ candidate: prefCandidate, revision: 1 }],
        onUpdated: vi.fn(),
        onOpenReview: vi.fn()
      }))
    })

    const tweakBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Tweak'))!
    act(() => { tweakBtn.click() })
    const textarea = host.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Edited text')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const resetBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Reset suggestion')
    )!
    act(() => { resetBtn.click() })
    expect(textarea.value).toBe('Answer in Chinese.')

    const allChatsBtn = [...host.querySelectorAll<HTMLButtonElement>('.direct-memory-scope-chip')].find((b) =>
      b.textContent?.includes('All chats')
    )!
    act(() => { allChatsBtn.click() })
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    })
    expect(mocks.request).toHaveBeenNthCalledWith(1, '/v1/agents/agent-1/memories', 'POST', {
      clientRequestId: 'req-1',
      conversationId: 'room-1',
      content: 'Answer in Chinese.',
      type: 'preference',
      shared: true
    })
  })
})
