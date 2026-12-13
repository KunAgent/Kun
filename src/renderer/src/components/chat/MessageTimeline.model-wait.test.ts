// @vitest-environment jsdom

import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from '../../store/chat-store'
import {
  LiveTurnProgressRow,
  MODEL_WAIT_VARIANTS,
  MODEL_WAIT_VARIANT_INTERVAL_MS,
  pickModelWaitVariant
} from './message-timeline-live-progress'
import { turnModelIcon } from './message-timeline-model-icon'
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
  it('restores the animated Kun after asset failure or an unknown model', () => {
    render()
    act(() => { container.querySelector('.ds-model-pulse img')!.dispatchEvent(new Event('error')) })
    expect(container.querySelector('.ds-work-logo.is-active .ds-work-logo-bubbles')).not.toBeNull()
    render({ modelLabel: 'unknown-model' })
    expect(mark()).toBeUndefined()
    expect(container.querySelector('.ds-work-logo-phase-trail')).not.toBeNull()
  })
  it('keeps tool and user input states separate', () => {
    render({ tool: { kind: 'tool', id: 'run', summary: 'run', status: 'running' } })
    expect(mark()).toBeUndefined()
    expect(container.querySelector('.ds-work-logo')).not.toBeNull()
    render({ awaitingUserInput: true })
    expect(container.querySelector('.ds-model-pulse, .ds-shiny-text, .ds-work-logo')).toBeNull()
    expect(container.querySelector('[role="img"]')).not.toBeNull()
  })
  it('fades on first content, cancels stale exits, and resumes after another tool', () => {
    render()
    render({ replying: true })
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
    act(() => { vi.advanceTimersByTime(119) })
    expect(mark()).toBe('openai')
    render()
    act(() => { vi.advanceTimersByTime(120) })
    expect(mark()).toBe('openai')
    render({ replying: true })
    act(() => { vi.advanceTimersByTime(120) })
    expect(container.childElementCount).toBe(0)
    render()
    expect(mark()).toBe('openai')
  })
  it('disables mascot motion and exits immediately with reduced motion, without stopping the clock', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    render({ modelLabel: 'unknown-model' })
    expect(container.querySelector('.ds-work-logo.is-active')).toBeNull()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(container.textContent).toContain('59s')
    render({ replying: true })
    expect(container.childElementCount).toBe(0)
  })

  it('picks among orbit, aura, and ink without repeating the current variant', () => {
    expect(pickModelWaitVariant(undefined, () => 0)).toBe('orbit')
    expect(pickModelWaitVariant(undefined, () => 0.4)).toBe('aura')
    expect(pickModelWaitVariant(undefined, () => 0.99)).toBe('ink')
    for (const current of MODEL_WAIT_VARIANTS) {
      expect(pickModelWaitVariant(current, () => 0)).not.toBe(current)
      expect(pickModelWaitVariant(current, () => 0.99)).not.toBe(current)
    }
  })

  it('randomly cycles across A/B/C during long waits and re-randomizes after tool runs', () => {
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0)
    const variant = () => container.querySelector('[data-wait-model]')?.getAttribute('data-wait-variant')

    render()
    expect(variant()).toBe('orbit')
    expect(container.querySelector('.ds-model-pulse-mark-fill')).toBeNull()
    expect(container.querySelector('.ds-model-wave-char')).toBeNull()

    // From 'orbit', remaining pool is ['aura', 'ink']: 0 -> 'aura'.
    randomSpy.mockReturnValue(0)
    act(() => { vi.advanceTimersByTime(MODEL_WAIT_VARIANT_INTERVAL_MS) })
    expect(variant()).toBe('aura')
    expect(container.querySelector('.ds-model-pulse-mark-fill')).toBeNull()
    expect(container.querySelector('.ds-model-wave-char')).toBeNull()

    // From 'aura', remaining pool is ['orbit', 'ink']: 0.99 -> 'ink'.
    randomSpy.mockReturnValue(0.99)
    act(() => { vi.advanceTimersByTime(MODEL_WAIT_VARIANT_INTERVAL_MS) })
    expect(variant()).toBe('ink')
    expect(container.querySelector('.ds-model-pulse-mark-fill')).not.toBeNull()
    const waveChars = container.querySelectorAll('.ds-model-wave-char')
    expect(waveChars.length).toBeGreaterThan(0)
    expect(container.querySelector('.ds-wait-wave-label')?.textContent).toBe(
      container.querySelector('.ds-wait-wave-label')?.getAttribute('aria-label')
    )

    // Tool activity clears model-wait mode; returning picks a fresh non-repeating variant.
    render({ tool: { kind: 'tool', id: 'run', summary: 'run', status: 'running' } })
    expect(variant()).toBeUndefined()
    // From 'ink', remaining pool is ['orbit', 'aura']: 0 -> 'orbit'.
    randomSpy.mockReturnValue(0)
    render({ tool: undefined })
    expect(variant()).toBe('orbit')
  })

  it('keeps the model wait elapsed timer quiet and rolls only changed digits', () => {
    render()
    const elapsedWrap = container.querySelector('.ds-wait-elapsed')
    expect(elapsedWrap).not.toBeNull()
    expect(elapsedWrap?.classList.contains('ds-shiny-text')).toBe(false)
    expect(elapsedWrap?.querySelectorAll('.ds-elapsed-digit-roll').length).toBe(0)

    act(() => { vi.advanceTimersByTime(1000) })
    expect(elapsedWrap?.textContent).toContain('59s')
    const rolled = [...(elapsedWrap?.querySelectorAll('.ds-elapsed-digit-roll') ?? [])].map((el) => el.textContent)
    expect(rolled).toEqual(['9'])
  })

  it('keeps model wait variant static and skips char-wave and digit-roll under reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    vi.spyOn(Math, 'random').mockReturnValue(0.99)
    render()
    expect(container.querySelector('[data-wait-model]')?.getAttribute('data-wait-variant')).toBe('ink')
    expect(container.querySelector('.ds-model-wave-char')).toBeNull()

    act(() => { vi.advanceTimersByTime(MODEL_WAIT_VARIANT_INTERVAL_MS) })
    expect(container.querySelector('[data-wait-model]')?.getAttribute('data-wait-variant')).toBe('ink')
    expect(container.querySelector('.ds-elapsed-digit-roll')).toBeNull()
    expect(container.textContent).toContain('1m 5s')
  })
})
