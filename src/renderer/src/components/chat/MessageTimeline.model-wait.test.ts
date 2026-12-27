// @vitest-environment jsdom

import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as zoom from '../../lib/body-zoom'
import { useChatStore } from '../../store/chat-store'
import { LiveTurnProgressRow } from './message-timeline-live-progress'
import { turnModelIcon } from './message-timeline-model-icon'
import { resolveTurnIdentityTooltip } from './TurnIdentityBadge'
import '../../i18n'

describe('turn model identity', () => {
  it.each([
    ['gpt-6.3-astra', 'openai'], ['Claude Sonnet 4.6', 'claude'],
    ['openrouter/claude-opus-4', 'claude'], ['deepseek-v4-pro', 'deepseek'],
    ['google/gemini-3', 'gemini'], ['xai/grok-4', 'grok'], ['kimi-k2', 'kimi'],
    ['qwen3.5-plus', 'alibaba'], ['glm-5', 'zhipu'], ['codestral-latest', 'mistral'],
    ['MiniMax-M2', 'minimax'], ['doubao-seed', 'doubao'], ['mimo-v2', 'mimo'],
    ['step-3.5-flash', 'stepfun'], ['custom-gpt', undefined], ['auto', undefined]
  ])('resolves %s independently of a different thread model', (model, mark) => {
    expect(turnModelIcon(model, { model: 'other', providerId: 'codex' }, [])).toBe(mark)
  })

  it('uses a matching preset but never guesses between accounts', () => {
    const groups = [
      { providerId: 'account-a', presetSource: 'openai-api', modelIds: ['alias'], label: 'A' },
      { providerId: 'account-b', presetSource: 'claude-subscription', modelIds: ['alias'], label: 'B' }
    ]
    expect(turnModelIcon('alias', undefined, groups)).toBeUndefined()
    expect(turnModelIcon('alias', { model: 'alias', providerId: 'account-b' }, groups)).toBe('claude')
  })

  it('formats identity tooltip without duplicating the brand prefix', () => {
    expect(resolveTurnIdentityTooltip(undefined, 'openai', 'gpt-5.4')).toEqual({ primary: 'OpenAI', secondary: 'gpt-5.4' })
    expect(resolveTurnIdentityTooltip(undefined, 'claude', 'Claude Sonnet 4.6')).toEqual({
      primary: 'Anthropic',
      secondary: 'Claude Sonnet 4.6'
    })
    expect(resolveTurnIdentityTooltip(undefined, 'deepseek', 'deepseek-v4-pro')).toEqual({ primary: 'deepseek-v4-pro' })
    expect(resolveTurnIdentityTooltip('devin', undefined, 'gpt-5.4')).toEqual({ primary: 'Devin', secondary: 'gpt-5.4' })
    expect(resolveTurnIdentityTooltip('devin', undefined, 'auto')).toEqual({ primary: 'Devin', secondary: undefined })
  })
})

describe('live model wait row', () => {
  let container: HTMLDivElement
  let root: Root
  const started = Date.parse('2026-12-12T00:00:00Z')
  const initial = useChatStore.getState()
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(started + 58000)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    container = document.createElement('div')
    root = createRoot(container)
    useChatStore.setState({ threads: [{ id: 't', title: 'Chat', model: 'claude-sonnet-4', updatedAt: '', mode: 'code' }] })
  })
  afterEach(() => {
    act(() => root.unmount())
    useChatStore.setState(initial, true)
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  function render(props: Partial<ComponentProps<typeof LiveTurnProgressRow>> = {}): void {
    act(() => root.render(createElement(LiveTurnProgressRow, {
      thinking: false, waitingForModel: true, modelLabel: 'gpt-6.3-astra', threadId: 't', liveStartedAtMs: started, ...props
    })))
  }
  const mark = () => container.querySelector('[data-wait-model]')?.getAttribute('data-wait-model')
  const state = () => container.querySelector('[data-turn-rose]')?.getAttribute('data-turn-rose')
  it.each(['devin', 'codex', 'opencode', 'custom-test'])('shows the running %s agent across work states', (harnessId) => {
    useChatStore.setState(({ threads }) => ({ threads: [{ ...threads[0], harnessId }], composerHarnessId: 'kun' }))
    const expected = harnessId === 'custom-test' ? 'unknown' : harnessId
    for (const props of [{}, { thinking: true }, { waitingForModel: false }, { activityLabel: 'Review' },
      { tool: { kind: 'tool', id: 'run', summary: 'run', status: 'running' } as const }]) {
      render(props)
      expect(container.querySelector(`[data-agent-icon="${expected}"]`)).not.toBeNull()
      expect(container.querySelector('.ds-work-logo, [data-provider-icon]')).toBeNull()
      expect(container.querySelector('.ds-wait-elapsed')).not.toBeNull()
    }
    render({ awaitingUserInput: true })
    expect(container.querySelector('[data-agent-icon]')).toBeNull()
  })
  it('does not show the next agent before handoff', () => {
    useChatStore.setState({ composerHarnessId: 'devin' })
    render({ waitingForModel: false })
    expect(state()).toBe('working')
    expect(container.querySelector('[data-agent-icon]')).toBeNull()
  })
  it('keeps the generic working label steady while the clock advances', () => {
    render({ waitingForModel: false })
    const status = container.querySelector('[role="status"]')!
    expect(status.textContent).toBeTruthy()
    const label = status.textContent
    act(() => { vi.advanceTimersByTime(14400) })
    expect(status.textContent).toBe(label)
    expect(container.querySelector('canvas, .ds-shiny-text, .ds-work-logo')).toBeNull()
    expect(container.querySelector('.ds-wait-elapsed, .tabular-nums')?.textContent).toContain('01:12')
  })
  it('keeps the send-time identity and clock when the composer changes', () => {
    render()
    expect(mark()).toBe('openai')
    expect(container.querySelector('.ds-turn-identity')?.getAttribute('aria-label')).toContain('gpt-6.3-astra')
    act(() => { useChatStore.setState({ composerModel: 'gemini-3' }); vi.advanceTimersByTime(1000) })
    expect(container.textContent).toContain('00:59')
    expect(mark()).toBe('openai')
    render({ modelLabel: undefined })
    expect(mark()).toBe('claude')
  })
  it('falls back to the Kun logo and retains the model name on asset failure or unknown models', () => {
    render()
    expect(container.querySelector('.ds-turn-identity-mark[data-provider-icon="openai"]')).not.toBeNull()
    act(() => { container.querySelector('.ds-turn-identity img')!.dispatchEvent(new Event('error')) })
    expect(mark()).toBe('kun')
    expect(container.querySelector('[data-provider-icon="kun"]')).not.toBeNull()
    render({ modelLabel: 'unknown-model' })
    expect(mark()).toBe('kun')
    expect(container.querySelector('.ds-turn-identity')?.getAttribute('aria-label')).toContain('unknown-model')
    expect(container.querySelector('canvas')).toBeNull()
  })
  it('leads with the activity and keeps the MiniMax identity available after the clock', () => {
    render({ modelLabel: 'MiniMax-M2' })
    expect(container.querySelector('canvas')).toBeNull()
    expect(container.querySelectorAll('[data-provider-icon="minimax"]')).toHaveLength(1)
    const status = container.querySelector('[role="status"][aria-live="polite"]')!
    const identity = container.querySelector('button.ds-turn-identity')!
    const elapsed = container.querySelector('.ds-wait-elapsed')!
    const glyph = container.querySelector('[data-activity-icon="model"]')!
    expect(glyph.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(elapsed.compareDocumentPosition(identity) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(status.compareDocumentPosition(elapsed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(elapsed.textContent?.trim()).toBe('00:58')
  })
  it.each([0.82, 1, 1.25])('anchors the model tooltip and arrow at %sx UI zoom', (scale) => {
    vi.spyOn(zoom, 'bodyZoom').mockReturnValue(scale)
    vi.stubGlobal('innerWidth', 1000 * scale)
    render()
    const trigger = container.querySelector<HTMLButtonElement>('button.ds-turn-identity')!
    // The trigger rect is scaled, but the tooltip's offset dimensions are not.
    const rect = (x: number, y: number) => new DOMRect(x * scale, y * scale, 24 * scale, 24 * scale)
    const anchor = vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(rect(388, 500))
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(160)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(30)
    act(() => {
      trigger.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
      vi.advanceTimersByTime(140)
    })
    const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!
    const pointerX = () => parseFloat(tip.style.left) + parseFloat(tip.style.getPropertyValue('--tip-pointer'))
    expect(tip.dataset.placement).toBe('top')
    expect(parseFloat(tip.style.left)).toBeCloseTo(400 - 160 / 2)
    expect(parseFloat(tip.style.top)).toBeCloseTo(500 - 30 - 7)
    expect(pointerX()).toBeCloseTo(400)

    anchor.mockReturnValue(rect(960, 12))
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(tip.dataset.placement).toBe('bottom')
    expect(parseFloat(tip.style.left)).toBeCloseTo(1000 - 160 - 8)
    expect(parseFloat(tip.style.top)).toBeCloseTo(12 + 24 + 7)
    expect(pointerX()).toBeCloseTo(960 + 12)
  })
  it('reveals model details on hover or click pin and dismisses on Escape, outside pointer, or reply exit', () => {
    render()
    const trigger = container.querySelector<HTMLButtonElement>('button.ds-turn-identity')!
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    expect(trigger.getAttribute('aria-pressed')).toBe('false')

    act(() => { trigger.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })) })
    act(() => { vi.advanceTimersByTime(139) })
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    const tip = document.querySelector('[role="tooltip"]')
    expect(tip).not.toBeNull()
    expect(tip?.textContent).toContain('OpenAI')
    expect(tip?.textContent).toContain('gpt-6.3-astra')
    expect(trigger.getAttribute('aria-describedby')).toBe(tip?.id)

    act(() => { trigger.dispatchEvent(new MouseEvent('pointerout', { bubbles: true })) })
    expect(document.querySelector('[role="tooltip"]')).toBeNull()

    act(() => { trigger.click() })
    expect(trigger.getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('gpt-6.3-astra')
    act(() => { trigger.dispatchEvent(new MouseEvent('pointerout', { bubbles: true })) })
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull()

    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(trigger.getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelector('[role="tooltip"]')).toBeNull()

    act(() => { trigger.click() })
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull()
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(trigger.getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelector('[role="tooltip"]')).toBeNull()

    act(() => { trigger.click() })
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull()
    render({ replying: true })
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    const row = container.firstElementChild as HTMLElement
    expect(row.style.opacity).toBe('0')
    expect(row.style.transform).toBe('')
  })
  it('keeps model fallback, tools and explicit waits distinct without rotating marks', () => {
    render()
    act(() => { vi.advanceTimersByTime(14400) })
    expect(state()).toBe('thinking')
    expect(mark()).toBe('openai')
    expect(container.querySelector('canvas')).toBeNull()
    render({ tool: { kind: 'tool', id: 'run', summary: 'run', status: 'running' } })
    expect(mark()).toBeUndefined()
    expect(state()).toBe('working')
    render({ backoff: true })
    expect(state()).toBe('waiting')
    expect(mark()).toBe('openai')
    expect(container.querySelector('canvas')).toBeNull()
    render({ awaitingUserInput: true })
    expect(state()).toBe('waiting')
    expect(container.querySelector('canvas')).toBeNull()
    expect(container.querySelector('.ds-shiny-text, .ds-work-logo')).toBeNull()
  })
  it('only mounts a structured file path on demand and resets on a new tool', () => {
    const tool = { kind: 'tool', id: 'one', summary: 'private', status: 'running',
      filePath: '/private/file.ts', meta: { toolName: 'edit' } } as const
    render({ tool })
    expect(container.querySelector('[data-activity-icon="edit"]')).not.toBeNull()
    expect(container.innerHTML).not.toContain('/private/')
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    act(() => toggle.click())
    expect(container.querySelector('code')?.textContent).toBe(tool.filePath)
    act(() => toggle.click())
    expect(container.querySelector('code')).toBeNull()
    act(() => toggle.click())
    render({ tool: { ...tool, id: 'two', meta: { toolName: 'read' } } })
    expect(container.querySelector('[data-activity-icon="read"]')).not.toBeNull()
    expect(container.innerHTML).not.toContain('/private/')
    render({ awaitingUserInput: true })
    expect(container.querySelector('[data-activity-icon="waiting"]')).not.toBeNull()
    expect(container.querySelector('.ds-wait-elapsed')).toBeNull()
  })
  it('fades on first content, cancels stale exits, and resumes after another tool', () => {
    render()
    render({ replying: true })
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
    act(() => { vi.advanceTimersByTime(179) })
    expect(mark()).toBe('openai')
    render()
    act(() => { vi.advanceTimersByTime(180) })
    expect(mark()).toBe('openai')
    render({ replying: true })
    act(() => { vi.advanceTimersByTime(179) })
    expect(mark()).toBe('openai')
    act(() => { vi.advanceTimersByTime(1) })
    expect(container.childElementCount).toBe(0)
    render()
    expect(mark()).toBe('openai')
  })
  it('keeps elapsed ticks outside the polite status without creating animation nodes', () => {
    render()
    const elapsedWrap = container.querySelector('.ds-wait-elapsed')
    const status = container.querySelector('[role="status"][aria-live="polite"]')
    expect(status?.textContent).toBeTruthy()
    expect(status?.contains(elapsedWrap)).toBe(false)
    expect(elapsedWrap?.classList.contains('ds-shiny-text')).toBe(false)
    expect(elapsedWrap?.querySelectorAll('.ds-elapsed-digit-roll').length).toBe(0)
    const tick = elapsedWrap?.querySelector('.tabular-nums')?.firstChild
    expect(tick?.nodeValue).toBe('00:58')
    act(() => { vi.advanceTimersByTime(1000) })
    expect(elapsedWrap?.textContent).toContain('00:59')
    expect(elapsedWrap?.querySelector('.tabular-nums')?.firstChild).toBe(tick)
    expect(elapsedWrap?.querySelector('.ds-elapsed-digit-roll')).toBeNull()
  })
  it('skips digit roll and exits immediately under reduced motion, without stopping the clock', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
    render()
    act(() => { vi.advanceTimersByTime(7200) })
    expect(container.querySelector('.ds-elapsed-digit-roll')).toBeNull()
    expect(container.textContent).toContain('01:05')
    render({ replying: true })
    expect(container.childElementCount).toBe(0)
  })
})
