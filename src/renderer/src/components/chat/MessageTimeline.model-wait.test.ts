// @vitest-environment jsdom

import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  it('keeps the send-time identity and clock when the composer changes', () => {
    render()
    expect(mark()).toBe('openai')
    expect(container.querySelector('[title]')?.getAttribute('title')).toContain('gpt-6.3-astra')
    act(() => { useChatStore.setState({ composerModel: 'gemini-3' }); vi.advanceTimersByTime(1000) })
    expect(container.textContent).toContain('59s')
    expect(mark()).toBe('openai')
    render({ modelLabel: undefined })
    expect(mark()).toBe('claude')
  })
  it('keeps the same rose and model title on asset failure and unknown models', () => {
    render()
    const rose = container.querySelector('canvas')
    expect(rose).not.toBeNull()
    expect(container.querySelector('.ds-turn-identity-mark[data-provider-icon="openai"]')).not.toBeNull()
    act(() => { container.querySelector('.ds-turn-identity img')!.dispatchEvent(new Event('error')) })
    expect(mark()).toBeUndefined()
    expect(container.querySelector('[data-provider-icon]')).toBeNull()
    expect(container.querySelector('canvas')).toBe(rose)
    render({ modelLabel: 'unknown-model' })
    expect(mark()).toBeUndefined()
    expect(rose?.title).toContain('unknown-model')
    expect(container.querySelector('.ds-work-logo')).toBeNull()
  })
  it('places the model logo after the status text and before the elapsed clock', () => {
    render()
    const rose = container.querySelector('canvas')!
    const status = container.querySelector('[role="status"][aria-live="polite"]')!
    const identity = container.querySelector('button.ds-turn-identity')!
    const elapsed = container.querySelector('.ds-wait-elapsed')!
    expect(rose.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(status.compareDocumentPosition(identity) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(identity.compareDocumentPosition(elapsed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(elapsed.textContent?.trim()).toBe('58s')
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
    const rose = container.querySelector('canvas')
    act(() => { vi.advanceTimersByTime(14400) })
    expect(state()).toBe('thinking')
    expect(container.querySelector('[data-wait-variant], .ds-model-pulse')).toBeNull()
    render({ tool: { kind: 'tool', id: 'run', summary: 'run', status: 'running' } })
    expect(mark()).toBeUndefined()
    expect(state()).toBe('working')
    render({ backoff: true })
    expect(state()).toBe('waiting')
    render({ awaitingUserInput: true })
    expect(state()).toBe('waiting')
    expect(container.querySelector('canvas')).toBe(rose)
    expect(container.querySelector('.ds-shiny-text, .ds-work-logo')).toBeNull()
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
  it('keeps elapsed ticks outside the polite status and rolls only changed digits', () => {
    render()
    const elapsedWrap = container.querySelector('.ds-wait-elapsed')
    const status = container.querySelector('[role="status"][aria-live="polite"]')
    expect(status?.textContent).toBeTruthy()
    expect(status?.contains(elapsedWrap)).toBe(false)
    expect(elapsedWrap?.classList.contains('ds-shiny-text')).toBe(false)
    expect(elapsedWrap?.querySelectorAll('.ds-elapsed-digit-roll').length).toBe(0)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(elapsedWrap?.textContent).toContain('59s')
    const rolled = [...(elapsedWrap?.querySelectorAll('.ds-elapsed-digit-roll') ?? [])].map((el) => el.textContent)
    expect(rolled).toEqual(['9'])
  })
  it('skips digit roll and exits immediately under reduced motion, without stopping the clock', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
    render()
    act(() => { vi.advanceTimersByTime(7200) })
    expect(container.querySelector('.ds-elapsed-digit-roll')).toBeNull()
    expect(container.textContent).toContain('1m 5s')
    render({ replying: true })
    expect(container.childElementCount).toBe(0)
  })
})
