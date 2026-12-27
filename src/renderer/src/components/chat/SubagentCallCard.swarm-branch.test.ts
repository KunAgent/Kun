import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolBlock } from '../../agent/types'
import { SubagentCallCard, SubagentGroup } from './SubagentCallCard'

vi.mock('../../store/chat-store', () => ({
  useChatStore: (selector: (state: object) => unknown) => selector({})
}))

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, fallback?: string | { defaultValue?: string }) =>
      (typeof fallback === 'string' ? fallback : fallback?.defaultValue) ?? key
  })
}))

function member(id: string, seq: number, status: 'queued' | 'running' | 'completed' | 'failed', tool = 'delegate_task'): ToolBlock {
  return {
    kind: 'tool',
    id: `call-${id}`,
    turnId: 'parent-turn',
    createdAt: '2026-08-12T00:00:00.000Z',
    summary: tool,
    status: status === 'completed' ? 'success' : status === 'failed' ? 'error' : 'running',
    toolKind: 'tool_call',
    meta: {
      toolName: tool,
      child: {
        parentTurnId: 'parent-turn',
        childId: `child-${id}`,
        childLabel: `Task ${id}`,
        childSeq: seq,
        childStatus: status
      }
    }
  }
}

describe('SubagentGroup branch trail', () => {
  let renderer: ReactTestRenderer | undefined
  const onOpenChildThread = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.useFakeTimers()
    onOpenChildThread.mockClear()
  })

  afterEach(async () => {
    await act(async () => renderer?.unmount())
    renderer = undefined
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function renderGroup(...blocks: ToolBlock[]) {
    await act(async () => {
      const element = createElement(SubagentGroup, { blocks, onOpenChildThread })
      if (renderer) renderer.update(element)
      else renderer = create(element)
    })
  }

  const branches = () => renderer!.root.findAll((node) =>
    node.type === 'span' && typeof node.props['data-swarm-branch'] === 'string'
  )
  const states = () => branches().map(({ props }) => [props['data-swarm-branch'], props['data-branch-motion']])
  const toggle = () => act(async () => {
    renderer!.root.findByProps({ 'data-testid': 'subagent-group-toggle' }).props.onClick()
  })

  it('toggles the preview without collapsing the group or offering a preview before a child starts', async () => {
    await renderGroup(member('first', 1, 'running'), member('next', 2, 'queued'))
    await toggle()
    const preview = renderer!.root.findByProps({ 'data-testid': 'explore-peek-button' })
    expect(preview.props['aria-expanded']).toBe(false)
    await act(async () => preview.props.onClick({ stopPropagation() {} }))
    expect(preview.props['aria-expanded']).toBe(true)
    expect(renderer!.root.findByProps({ 'data-testid': 'subagent-group-toggle' }).props['aria-expanded']).toBe(true)
    await toggle()
    expect(branches()).toHaveLength(0)
  })

  it('tracks each member by call across updates, independently of sibling ordering and status', async () => {
    const running = member('run', 1, 'running')
    const queued = member('queue', 2, 'queued')
    const failed = member('error', 3, 'failed')
    await renderGroup(queued, failed, member('run', 1, 'queued'))
    expect(branches()).toHaveLength(0)
    await toggle()
    await renderGroup(queued, failed, running)
    expect(states()).toEqual([['running', 'dispatch'], ['queued', undefined], ['failed', undefined]])
    const cards = renderer!.root.findAllByProps({ 'data-testid': 'subagent-call-card' })
    expect(cards.map((card) => card.props['aria-label'].split(' · ')[0])).toEqual(['Task run', 'Task queue', 'Task error'])
    expect(branches().every((branch) => branch.props['aria-hidden'] === 'true')).toBe(true)
    expect(cards[0]!.findByProps({ 'data-swarm-branch': 'running' })).toBe(branches()[0])
    await act(async () => cards[0]!.findByProps({ 'data-testid': 'explore-open-process-button' })
      .props.onClick({ stopPropagation() {} }))
    expect(onOpenChildThread).toHaveBeenCalledWith('child-run')

    await renderGroup(failed, member('run', 1, 'completed'), member('queue', 2, 'running'))
    expect(states()).toEqual([['done', 'settle'], ['running', 'dispatch'], ['failed', undefined]])
    await act(async () => { vi.advanceTimersByTime(280) })
    expect(states()).toEqual([['done', undefined], ['running', undefined], ['failed', undefined]])
    await renderGroup(member('run', 1, 'completed'), member('queue', 2, 'failed'), failed)
    expect(states()).toEqual([['done', undefined], ['failed', 'settle'], ['failed', undefined]])
  })

  it('does not light a sibling that has no recorded child status', async () => {
    const wrapper = member('unrecorded', 2, 'running')
    wrapper.meta = { toolName: 'delegate_task' }
    await renderGroup(member('run', 1, 'queued'), wrapper)
    await toggle()
    await renderGroup(member('run', 1, 'running'), wrapper)
    expect(states()).toEqual([['unrecorded', undefined], ['running', 'dispatch']])
    await act(async () => { vi.advanceTimersByTime(280) })
    await renderGroup(member('run', 1, 'running'), member('unrecorded', 2, 'running'))
    expect(states()).toEqual([['running', undefined], ['running', 'dispatch']])
  })

  it('renders settled history still and does not replay changes while collapsed', async () => {
    const settled = member('history', 1, 'completed')
    const queued = member('queue', 2, 'queued')
    await renderGroup(settled, queued)
    await toggle()
    expect(states()).toEqual([['done', undefined], ['queued', undefined]])
    await renderGroup(settled, member('queue', 2, 'running'))
    expect(states()).toEqual([['done', undefined], ['running', 'dispatch']])
    await toggle()
    expect(branches()).toHaveLength(0)
    await toggle()
    expect(states()).toEqual([['done', undefined], ['running', undefined]])
    await toggle()
    await renderGroup(settled, member('queue', 2, 'failed'))
    await toggle()
    expect(states()).toEqual([['done', undefined], ['failed', undefined]])
  })

  it('keeps live branches static with reduced motion enabled', async () => {
    vi.stubGlobal('window', {
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      matchMedia: () => ({ matches: true })
    })
    const running = member('run', 1, 'running')
    const queued = member('queue', 2, 'queued')
    await renderGroup(running, queued)
    await toggle()
    expect(states()).toEqual([['running', undefined], ['queued', undefined]])
    await renderGroup(member('run', 1, 'failed'), member('queue', 2, 'running'))
    expect(states()).toEqual([['failed', undefined], ['running', undefined]])
  })

  it('leaves standalone cards, single-member groups and explore stacks unadorned', async () => {
    const block = member('solo', 1, 'running')
    await act(async () => { renderer = create(createElement(SubagentCallCard, { block })) })
    expect(branches()).toHaveLength(0)
    await renderGroup(block)
    expect(branches()).toHaveLength(0)
    await renderGroup(member('explore-a', 1, 'completed', 'fast_context'), member('explore-b', 2, 'running', 'fast_context'))
    expect(renderer!.root.findByProps({ 'data-testid': 'explore-independent-stack' })).toBeTruthy()
    expect(branches()).toHaveLength(0)
  })
})
