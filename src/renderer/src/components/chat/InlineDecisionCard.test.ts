import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TopicBriefDocument, TopicBriefWaitingItem } from '../../topic-brief/topic-brief-types'
import { groupTurnDecisionItems, TurnInlineDecisionCards } from './InlineDecisionCard'

const mockState = vi.hoisted(() => ({
  briefByThreadId: {} as Record<string, TopicBriefDocument>,
  busyByThreadId: {} as Record<string, boolean>,
  errorByThreadId: {} as Record<string, string | null>,
  answerWaitingItems: vi.fn(),
  chatActiveThreadId: 'thr_1' as string | null,
  chatBusy: false
}))

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (_key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? _key
  })
}))

vi.mock('../../topic-brief/topic-brief-store', () => ({
  useTopicBriefStore: (selector: (s: unknown) => unknown) => selector({
    briefByThreadId: mockState.briefByThreadId,
    busyByThreadId: mockState.busyByThreadId,
    errorByThreadId: mockState.errorByThreadId,
    answerWaitingItems: mockState.answerWaitingItems
  })
}))

vi.mock('../../store/chat-store', () => ({
  useChatStore: (selector: (s: unknown) => unknown) => selector({
    activeThreadId: mockState.chatActiveThreadId,
    busy: mockState.chatBusy
  })
}))

function sampleBrief(waitingOnYou: TopicBriefWaitingItem[]): TopicBriefDocument {
  return {
    version: 1,
    threadId: 'thr_1',
    revision: 3,
    autopilot: true,
    goal: 'Mobile share to topic',
    progress: 'Research #2516 done',
    next: 'Wait for confirmation',
    waitingOnYou,
    recentCompleted: [],
    compactionCount: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z'
  }
}

const sampleItems: TopicBriefWaitingItem[] = [
  {
    id: 'w_1',
    title: 'Target destination when sharing?',
    detail: 'Choose default entry point.',
    groupId: 'grp_research_1',
    sourceTurnId: 'turn_research_1',
    inputKind: 'single_select',
    taskSeq: 2516,
    options: [
      { id: 'current', label: 'Current active topic', recommended: true },
      { id: 'picker', label: 'Always open picker' }
    ],
    createdAt: '2026-10-01T00:00:00.000Z'
  },
  {
    id: 'w_2',
    title: 'Supported share content types?',
    detail: '',
    groupId: 'grp_research_1',
    sourceTurnId: 'turn_research_1',
    inputKind: 'multi_select',
    taskSeq: 2516,
    options: [
      { id: 'text', label: 'Text & URLs', recommended: true },
      { id: 'image', label: 'Images', recommended: true },
      { id: 'video', label: 'Video files' }
    ],
    createdAt: '2026-10-01T00:00:00.000Z'
  }
]

let renderer: ReactTestRenderer | undefined

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  mockState.briefByThreadId = {}
  mockState.busyByThreadId = {}
  mockState.errorByThreadId = {}
  mockState.chatActiveThreadId = 'thr_1'
  mockState.chatBusy = false
  mockState.answerWaitingItems.mockReset().mockResolvedValue({ brief: sampleBrief([]) })
})

afterEach(async () => {
  if (renderer) await act(async () => renderer?.unmount())
  renderer = undefined
})

describe('InlineDecisionCard', () => {
  it('groups structured items matching sourceTurnId while preserving order', () => {
    const groups = groupTurnDecisionItems([
      ...sampleItems,
      {
        id: 'w_plain',
        title: 'Plain text blocker',
        detail: '',
        sourceTurnId: 'turn_research_1',
        createdAt: '2026-10-01T00:00:00.000Z'
      },
      {
        id: 'w_other_turn',
        title: 'Other turn choice',
        detail: '',
        sourceTurnId: 'turn_other',
        options: [{ id: 'a', label: 'A' }],
        createdAt: '2026-10-01T00:00:00.000Z'
      }
    ], 'turn_research_1')

    expect(groups).toHaveLength(2)
    expect(groups[0]?.groupId).toBe('grp_research_1')
    expect(groups[0]?.items.map((item) => item.id)).toEqual(['w_1', 'w_2'])
    expect(groups[1]?.items.map((item) => item.id)).toEqual(['w_plain'])
  })

  it('surfaces unmatched pending items on the latest turn', () => {
    const groups = groupTurnDecisionItems([
      {
        id: 'w_plain',
        title: 'Review tws_abc123 in Task Workspaces',
        detail: '请在任务工作区中选择并预览并行结果',
        createdAt: '2026-10-01T00:00:00.000Z'
      },
      {
        id: 'w_other_turn',
        title: 'Other turn choice',
        detail: '',
        sourceTurnId: 'turn_other',
        options: [{ id: 'a', label: 'A' }],
        createdAt: '2026-10-01T00:00:00.000Z'
      }
    ], 'turn_latest', { latestTurn: true })

    expect(groups.map((group) => group.items.map((item) => item.id))).toEqual([['w_plain']])
  })

  it('supports pick-recommended, multi-select toggling, and batched confirmation submit', async () => {
    mockState.briefByThreadId.thr_1 = sampleBrief(sampleItems)

    await act(async () => {
      renderer = create(createElement(TurnInlineDecisionCards, {
        threadId: 'thr_1',
        turnId: 'turn_research_1',
        turnBusy: false
      }))
    })

    const submitBefore = renderer!.root.findByProps({ 'data-inline-decision-submit': true })
    expect(submitBefore.props.disabled).toBe(true)

    // Pick recommended populates both single_select and multi_select questions.
    const applyRec = renderer!.root.findByProps({ 'data-inline-decision-apply-recommended': true })
    await act(async () => {
      applyRec.props.onClick()
    })

    // Add a third multi-select option as well.
    const videoBtn = renderer!.root.findByProps({ 'data-inline-decision-option': 'w_2:video' })
    await act(async () => {
      videoBtn.props.onClick()
    })

    const submitReady = renderer!.root.findByProps({ 'data-inline-decision-submit': true })
    expect(submitReady.props.disabled).toBe(false)

    await act(async () => {
      await submitReady.props.onClick()
    })

    expect(mockState.answerWaitingItems).toHaveBeenCalledTimes(1)
    expect(mockState.answerWaitingItems).toHaveBeenCalledWith('thr_1', [
      { id: 'w_1', selectedOptionIds: ['current'] },
      { id: 'w_2', selectedOptionIds: ['text', 'image', 'video'] }
    ])
  })

  it('disables confirmation while the turn is still streaming and renders confirmed archive state after submission', async () => {
    mockState.briefByThreadId.thr_1 = sampleBrief(sampleItems)
    mockState.chatBusy = true

    await act(async () => {
      renderer = create(createElement(TurnInlineDecisionCards, {
        threadId: 'thr_1',
        turnId: 'turn_research_1',
        turnBusy: true
      }))
    })

    const applyRec = renderer!.root.findByProps({ 'data-inline-decision-apply-recommended': true })
    await act(async () => {
      applyRec.props.onClick()
    })
    const submitBlocked = renderer!.root.findByProps({ 'data-inline-decision-submit': true })
    expect(submitBlocked.props.disabled).toBe(true)

    // Once answered, card stays mounted in confirmed archive mode.
    mockState.chatBusy = false
    mockState.briefByThreadId.thr_1 = sampleBrief([
      {
        ...sampleItems[0]!,
        selectedOptionIds: ['current'],
        answer: 'Current active topic',
        answeredAt: '2026-10-01T00:05:00.000Z'
      },
      {
        ...sampleItems[1]!,
        selectedOptionIds: ['text', 'image'],
        answer: 'Text & URLs; Images',
        answeredAt: '2026-10-01T00:05:00.000Z'
      }
    ])

    await act(async () => {
      renderer!.update(createElement(TurnInlineDecisionCards, {
        threadId: 'thr_1',
        turnId: 'turn_research_1',
        turnBusy: false
      }))
    })

    const card = renderer!.root.findByProps({ 'data-inline-decision-card': 'grp_research_1' })
    expect(card.props['data-inline-decision-state']).toBe('confirmed')
    expect(renderer!.root.findAllByProps({ 'data-inline-decision-submit': true })).toHaveLength(0)
  })

  it('requires a real answer to a worker question and keeps the draft after a failed send', async () => {
    mockState.briefByThreadId.thr_1 = sampleBrief([{
      id: 'ask', title: 'Which task workspace?', detail: '', questionId: 'question-1',
      inputKind: 'text', createdAt: '2026-10-01T00:00:00.000Z'
    }])
    mockState.answerWaitingItems.mockResolvedValueOnce(null)
    await act(async () => {
      renderer = create(createElement(TurnInlineDecisionCards, {
        threadId: 'thr_1', turnId: 'turn_latest', turnBusy: false, latestTurn: true
      }))
    })
    expect(renderer!.root.findAllByProps({ 'data-inline-waiting-handled': 'ask' })).toHaveLength(0)
    const submit = renderer!.root.findByProps({ 'data-inline-decision-submit': true })
    expect(submit.props.disabled).toBe(true)
    const input = renderer!.root.findByType('textarea')
    await act(async () => input.props.onChange({ target: { value: '  First one  ' } }))
    expect(submit.props.disabled).toBe(false)
    await act(async () => submit.props.onClick())
    expect(mockState.answerWaitingItems).toHaveBeenCalledWith('thr_1', [{ id: 'ask', answer: 'First one' }])
    expect(input.props.value).toBe('  First one  ')
  })

  it('keeps review and handled actions on the source turn without duplicating them on the latest turn', async () => {
    mockState.briefByThreadId.thr_1 = sampleBrief([{
      id: 'w_review',
      title: '主提示词与工具指导',
      detail: '请在任务工作区中选择并预览并行结果，再手动确认是否合入 tws_prompt1。',
      workspaceId: 'tws_prompt1',
      sourceTurnId: 'turn_old',
      createdAt: '2026-10-01T00:00:00.000Z'
    }])

    await act(async () => {
      renderer = create(createElement(TurnInlineDecisionCards, {
        threadId: 'thr_1',
        turnId: 'turn_latest',
        turnBusy: false,
        latestTurn: true
      }))
    })

    expect(renderer!.toJSON()).toBeNull()
    await act(async () => {
      renderer!.update(createElement(TurnInlineDecisionCards, {
        threadId: 'thr_1', turnId: 'turn_old', turnBusy: false
      }))
    })
    expect(renderer!.root.findAllByType('textarea')).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'data-inline-waiting-open-review': 'w_review' })).toBeTruthy()
    const handled = renderer!.root.findByProps({ 'data-inline-waiting-handled': 'w_review' })
    await act(async () => {
      await handled.props.onClick()
    })
    expect(mockState.answerWaitingItems).toHaveBeenCalledWith('thr_1', [
      { id: 'w_review', handled: true }
    ])
  })
})
