// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import type { ToolPresentationState } from '@shared/tool-presentation'
import { chatBlockFromItem, mergeChatBlocks } from '../../agent/kun-mapper'
import { ProcessSectionRow } from './message-timeline-process'
import { layoutTrajectory, recentTrajectoryTools, trajectoryGroups } from './tool-trajectory'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => undefined }
}))
vi.mock('../../product-analytics/work-presentation', () => ({
  useWorkPresentation: () => ({ ref: { current: null } })
}))

function tool(id: string, state: ToolPresentationState, parallelBatchId?: string): ToolBlock {
  return {
    kind: 'tool', id, turnId: 'turn', summary: 'read: private-path', detail: 'private-result',
    status: state === 'completed' ? 'success' : state === 'failed' || state === 'canceled' ? 'error' : 'running',
    meta: { toolName: 'read', parallelBatchId, toolPresentation: { version: 1, source: 'native', state, kind: 'read' } }
  }
}

function command(id: string, completed = true, toolName = 'bash'): ChatBlock {
  const common = { threadId: 'thread', turnId: 'turn', role: 'tool', callId: id, toolName,
    createdAt: '2026-01-01T00:00:00Z' } as const
  const call = chatBlockFromItem({ ...common, id, kind: 'tool_call', status: 'running', arguments: { command: 'git status' } })!
  if (!completed) return call
  return mergeChatBlocks([call, chatBlockFromItem({ ...common, id: `out-${id}`, kind: 'tool_result', status: 'completed',
    output: { exit_code: 0, output: 'OK' } })!])[0]
}

const done = tool('start', 'completed')
const fork = [tool('a', 'running', 'batch'), tool('b', 'running', 'batch')]
const settled = [tool('a', 'completed', 'batch'), tool('b', 'failed', 'batch')]

describe('tool trajectory geometry', () => {
  it('never connects different turns, unmarked calls or separate dispatches as siblings', () => {
    const blocks = [done, tool('empty', 'running', ' '), ...fork, tool('c', 'running', 'next'),
      { ...tool('d', 'running', 'next'), turnId: 'other' }]
    const nodes = layoutTrajectory(trajectoryGroups(blocks), new Map(blocks.map((b, i) => [b.id, i * 32 + 16])))
    expect(nodes.map((node) => node.lane)).toEqual([0, 0, 1, 2, 0, 0])
    expect(nodes.filter((node) => node.merge)).toHaveLength(0)
  })

  it('uses mounted row centers, preserves clipped lanes and breaks across virtual gaps', () => {
    const blocks = [done, tool('gap', 'completed'), ...settled]
    const nodes = layoutTrajectory(trajectoryGroups(blocks), new Map([['start', 16], ['b', 6400]]))
    expect(nodes).toHaveLength(2)
    expect(nodes[1]).toMatchObject({ y: 6400, lane: 2, state: 'failed' })
    expect(nodes[1].wire).toMatch(/^M9 6386 C/)
    expect(nodes[1].merge).toMatch(/9 6412$/)
  })

  it('shares one side line per serial run, never across turns or unmounted rows', () => {
    const steps = [command('one'), command('two'), command('three'), { ...command('other'), turnId: 'other' }]
    const groups = trajectoryGroups(steps)
    const centers = new Map(steps.map((step, index) => [step.id, [16, 76, 236, 268][index]]))
    const nodes = layoutTrajectory(groups, centers)
    expect(nodes.map(node => node.wire.includes(' C'))).toEqual([true, false, false, true])
    expect(nodes.map(node => Boolean(node.merge))).toEqual([false, false, true, true])
    expect(nodes[2].wire).toBe('M31 80 V236')
    centers.delete(steps[1].id)
    const clipped = layoutTrajectory(groups, centers)
    expect(clipped[0].merge).toBeUndefined()
    expect(clipped[1].wire).toBe('M31 222 V236')
    expect(clipped[1].trunk).toBe('M9 222 V250')
  })

  it('retains an active batch ahead of queued calls and clips older groups as a whole', () => {
    const queue = Array.from({ length: 8 }, (_, i) => tool(`q${i}`, 'pending'))
    const recent = recentTrajectoryTools([done, ...fork, ...queue])
    expect(recent).toHaveLength(4)
    expect(recent).toEqual([...fork, queue[0], queue[1]])
    expect(recentTrajectoryTools(queue)).toEqual(queue.slice(0, 4))
    expect(recentTrajectoryTools([])).toEqual([])
    const full = [...settled, tool('c', 'completed', 'batch'), tool('d', 'completed', 'batch')]
    expect(recentTrajectoryTools([done, ...full, ...queue])).toEqual(full)
    const tail = [tool('x', 'completed'), tool('y', 'completed'), tool('z', 'running')]
    expect(recentTrajectoryTools([...settled, ...tail])).toEqual([tail[2]])
  })
})

describe('live process trajectory', () => {
  let root: Root, host: HTMLDivElement
  const viewportRef: { current: HTMLDivElement | null } = { current: null }
  const render = async (blocks: ChatBlock[], processing = true, showTrajectory = true) => {
    await act(async () => root.render(createElement(ProcessSectionRow, {
      section: { id: 'execution', kind: 'execution', blocks }, processing, showTrajectory,
      singleReasoningSection: false, workspaceRoot: '/workspace', viewportRef
    })))
  }
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    viewportRef.current = host
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('does not dispatch a ready placeholder or a suppressed result, but draws the actual call', async () => {
    const ready: ToolBlock = { kind: 'tool', id: 'tool_turn_a', turnId: 'turn', status: 'running', summary: 'bash',
      meta: { callId: 'a', toolName: 'bash', runtimeStatus: 'tool_call_ready' } }
    const skipped: ToolBlock = { ...ready, id: 'skipped', status: 'error',
      meta: { callId: 'skip', sourceItemKind: 'tool_result', toolCallSuppressed: true } }
    await render([skipped, ready])
    expect(host.querySelector('[data-branch], .ds-trace-draw')).toBeNull()
    expect(host.querySelector('.ds-trace-preview-row[data-state="pending"]')).not.toBeNull()
    const running: ToolBlock = { ...ready, meta: { ...ready.meta, sourceItemKind: 'tool_call' } }
    await render([skipped, running])
    expect(host.querySelectorAll('[data-branch="tool"].ds-trace-draw')).toHaveLength(1)
    expect(host.querySelector('.ds-trace-join')).toBeNull()
    await render([skipped, { ...running, status: 'success', meta: { ...running.meta, sourceItemKind: 'tool_result' } }])
    expect(host.querySelector('[data-branch="tool"]')).toBeNull()
    expect(host.textContent).toContain('toolStateNotRun')
  })

  it('folds three successful commands into the existing summary while the model is still thinking', async () => {
    const complete = [command('a'), command('b'), command('c')]
    await render([complete[0], complete[1], command('c', false)])
    expect(host.querySelectorAll('.ds-trace-preview-row')).toHaveLength(1)
    expect(host.querySelector('.ds-trace-preview-row')?.getAttribute('data-state')).toBe('running')
    expect(host.querySelector('.ds-trace-join')).toBeNull()
    expect(host.textContent).not.toContain('git status')
    await render(complete)
    expect(host.querySelector('.ds-trace-preview, .ds-trace-rail')).toBeNull()
    const summary = host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
    expect(summary.textContent).toContain('groupRanCommands')
    expect(host.textContent).not.toContain('git status')
    await act(async () => summary.click())
    expect(host.querySelectorAll('[data-trajectory-row]')).toHaveLength(3)
    expect(host.textContent).toContain('git status')
    await act(async () => summary.click())
    expect(host.querySelector('.ds-tool-trace')).toBeNull()
  })

  it('separates serial runs at reasoning, with a single split and return per run in detail and history', async () => {
    const blocks: ChatBlock[] = [
      { id: 'wait', kind: 'system', text: 'Waiting for model', turnId: 'turn' },
      ...Array.from({ length: 5 }, (_, i) => command(`bash-${i}`)),
      { id: 'thought', kind: 'reasoning', text: 'Inspect', turnId: 'turn' },
      command('bash-5'), command('bash-6'), command('task', true, 'task_create')
    ]
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const index = blocks.findIndex(block => block.id === this.dataset.trajectoryRow)
      return new DOMRect(0, Math.max(0, index) * 32, 620, 32)
    })
    await render(blocks)
    const sides = () => [...host.querySelectorAll('[data-branch="tool"]')]
    expect(host.querySelector('.ds-trace-preview')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click())
    for (const live of [true, false]) {
      await render(blocks, live)
      expect(sides()).toHaveLength(8)
      expect(host.querySelectorAll('[data-state="context"]')).toHaveLength(2)
      expect(host.querySelector('.ds-trace-draw, .ds-trace-merge')).toBeNull()
      expect(sides().every(side => side.getAttribute('data-lane') === '0')).toBe(true)
      expect(sides().map(side => side.querySelector('.ds-trace-in path')?.getAttribute('d')?.includes(' C')))
        .toEqual([true, false, false, false, false, true, false, false])
      expect(sides().map(side => Boolean(side.querySelector('.ds-trace-join'))))
        .toEqual([false, false, false, false, true, false, false, true])
    }
  })

  it('returns only after the last command and draws a fast new arrival in an open section', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(100)
    const blocks = [command('a'), command('b', false)]
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const index = blocks.findIndex(block => block.id === this.dataset.trajectoryRow)
      return new DOMRect(0, Math.max(0, index) * 32, 620, 32)
    })
    await render([...blocks])
    expect(host.querySelector('.ds-trace-join')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('.ds-trace-preview')!.click())
    expect(host.querySelector('.ds-trace-join')).toBeNull()
    blocks[1] = command('b')
    await render([...blocks])
    expect(host.querySelectorAll('.ds-trace-merge')).toHaveLength(1)
    blocks.push(command('c'))
    await render([...blocks])
    expect(host.querySelectorAll('.ds-trace-draw.ds-trace-merge')).toHaveLength(1)
    expect(host.querySelector('.ds-trace-draw')?.getAttribute('style')).toContain('310ms')
  })

  it('draws a settled fork on the first live preview frame, but never on a manual remount', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(100)
    await render([done, ...settled])
    const strokes = host.querySelectorAll<SVGGElement>('.ds-trace-draw.ds-trace-merge')
    expect([...strokes].map(group => group.dataset.lane)).toEqual(['1', '2'])
    expect([...strokes].map(group => group.style.getPropertyValue('--trace-wait'))).toEqual(['360ms', '360ms'])
    expect(host.querySelector('[data-lane="0"].ds-trace-draw')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('.ds-trace-preview')!.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!.click())
    expect(host.querySelectorAll('.ds-trace-join')).toHaveLength(2)
    expect(host.querySelector('.ds-trace-draw, .ds-trace-merge')).toBeNull()
  })

  it('only draws new arrivals, then joins a fast batch after the last incoming stroke', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100)
    await render([done, tool('a', 'pending'), tool('b', 'pending')])
    expect(host.querySelector('.ds-trace-draw')).toBeNull()
    const queuedWidth = host.querySelector('.ds-trace-rail')!.getAttribute('width')
    await render([done, ...fork])
    const preview = host.querySelector('.ds-trace-preview')!
    expect(preview.querySelector('.ds-trace-rail')!.getAttribute('width')).toBe(queuedWidth)
    expect(preview.textContent).toContain('toolBuiltinRead')
    expect(preview.textContent).not.toContain('private-')
    expect(preview.querySelectorAll('.ds-trace-draw')).toHaveLength(2)
    expect(preview.querySelector('[data-lane="0"]')).toBeNull()
    const first = preview.querySelector('[data-lane="1"]')
    await render([done, settled[0], fork[1]])
    expect(preview.querySelector('.ds-trace-join')).toBeNull()
    clock.mockReturnValue(150)
    await render([done, ...settled])
    expect(preview.querySelector('[data-lane="1"]')).toBe(first)
    expect(preview.querySelectorAll('.ds-trace-merge')).toHaveLength(2)
    expect(preview.querySelector<SVGGElement>('.ds-trace-merge')?.style.getPropertyValue('--trace-wait')).toBe('310ms')
    expect(preview.querySelector('[data-lane="2"]')?.getAttribute('data-state')).toBe('failed')
    await render([done, ...settled], false)
    expect(host.querySelector('.ds-trace-preview')).toBeNull()
  })

  it('aligns the expanded rail to variable height rows and does not replay on toggling', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const y = this.dataset.trajectoryRow === 'b' ? 128 : 0
      return new DOMRect(0, y, 240, 32)
    })
    await render(fork)
    await act(async () => host.querySelector<HTMLButtonElement>('.ds-trace-preview')!.click())
    expect(host.querySelector('.ds-trace-preview')).toBeNull()
    expect(host.querySelectorAll('[data-trajectory-row]')).toHaveLength(2)
    expect(host.querySelector('[data-lane="2"] g[transform]')?.getAttribute('transform')).toBe('translate(31 144)')
    expect(host.querySelector('.ds-trace-draw')).toBeNull()
    const nested = host.querySelector<HTMLButtonElement>('[data-trajectory-row] button')!
    const key = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    await act(async () => { nested.dispatchEvent(key) })
    expect(key.defaultPrevented).toBe(false)
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!.click())
    expect(host.querySelector('.ds-trace-preview')).not.toBeNull()
    expect(host.querySelector('.ds-trace-draw')).toBeNull()
    await render([...fork, { kind: 'user_input', id: 'ask', requestId: 'input', status: 'pending', live: true,
      questions: [{ id: 'choice', header: 'Choice', question: 'Which one?', options: [] }] }])
    expect(host.querySelector('[data-block-id="ask"]')?.textContent).toContain('composerRecords.answerBelow')
    expect(host.querySelector('.ds-trace-preview')).toBeNull()
    await render(fork)
    expect(host.querySelector('.ds-trace-preview')).not.toBeNull()
  })

  it('updates the rail with the virtual window without waiting for DOM observer delivery', async () => {
    vi.stubGlobal('MutationObserver', undefined)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this === host ? 320 : 40
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(640)
    vi.spyOn(host, 'clientHeight', 'get').mockReturnValue(320)
    vi.spyOn(host, 'scrollHeight', 'get').mockReturnValue(96 * 40)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const row = this.closest<HTMLElement>('[data-timeline-virtual-row]')
      const top = Number(row?.style.transform.match(/translateY\(([-.\d]+)px\)/)?.[1] ?? 0)
      return new DOMRect(0, this === host ? 0 : top - host.scrollTop, 640, this.offsetHeight)
    })
    await render(Array.from({ length: 96 }, (_, i) => ({ ...tool(`row-${i}`, 'completed'), meta: { callId: `call-${i}` } })))
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click())
    for (const top of [0, 1840, 400]) {
      await act(async () => {
        host.scrollTop = top
        host.dispatchEvent(new Event('scroll'))
      })
      const rows = [...host.querySelectorAll<HTMLElement>('[data-trajectory-row]')]
      expect(rows.length).toBeLessThan(96)
      expect(rows.map((row) => row.dataset.trajectoryRow)).toContain(`row-${top / 40}`)
      const dots = [...host.querySelectorAll('.ds-trace-rail g[transform]')]
      expect(dots.map((dot) => dot.getAttribute('transform'))).toEqual(
        rows.map((row) => `translate(31 ${row.getBoundingClientRect().top + host.scrollTop + 20})`)
      )
      expect(host.querySelector('.ds-trace-draw')).toBeNull()
    }
  })

  it('keeps previous sections and reduced motion static, distinguishing cancellation from failure', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    await render(fork, true, false)
    expect(host.querySelector('.ds-trace-preview')).toBeNull()
    await render(fork)
    expect(host.querySelector('.ds-trace-draw')).toBeNull()
    await render([settled[0], tool('b', 'canceled', 'batch')])
    expect(host.querySelectorAll('.ds-trace-join')).toHaveLength(2)
    expect(host.querySelector('.ds-trace-merge')).toBeNull()
    expect(host.querySelector('[data-lane="2"]')?.getAttribute('data-state')).toBe('canceled')
  })
})
