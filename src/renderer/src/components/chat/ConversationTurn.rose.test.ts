// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatBlock } from '../../agent/types'
import i18n from '../../i18n'
import { ConversationTurn } from './MessageTimeline'
import { useTurnRoseSignal } from './use-turn-rose-signal'

vi.mock('./use-turn-rose-signal', () => ({ useTurnRoseSignal: vi.fn() }))

describe('ConversationTurn first-chunk rose', () => {
  let host: HTMLDivElement
  let root: Root
  let started: number
  let stroke: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    started = Date.now()
    vi.mocked(useTurnRoseSignal).mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    stroke = vi.fn()
    const context = {
      stroke, clearRect() {}, setTransform() {}, resetTransform() {}, scale() {}, translate() {}, rotate() {},
      save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {}, fill() {}
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
    host = document.createElement('div')
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function render({ live = '', liveReasoning = '', blocks = [], isProcessing = true }: {
    live?: string
    liveReasoning?: string
    blocks?: ChatBlock[]
    isProcessing?: boolean
  } = {}): void {
    act(() => root.render(createElement(ConversationTurn, {
      turn: {
        turnId: 'rose',
        user: { kind: 'user', id: 'u', turnId: 'rose', text: 'Hello', modelLabel: 'deepseek-chat' },
        blocks
      },
      isProcessing, liveStartedAtMs: started, liveReasoning, live,
      filePreviewWorkspaceRoot: '/tmp/project', viewportRef: { current: null }
    })))
  }
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
  const rose = () => host.querySelector('canvas')
  const logo = () => host.querySelector('.ds-turn-identity [data-provider-icon="deepseek"]')
  const status = () => host.querySelector('[data-turn-live-status-owner="generic"]')

  it('never flashes the logo for a fast response', async () => {
    render()
    advance(299)
    expect(status()).toBeNull()
    render({ live: 'Hello there ' })
    expect(status()).toBeNull()
    await act(async () => { await import('./StreamdownAssistant') })
    advance(500)
    expect(rose()).toBeNull()
    expect(host.textContent).toContain('Hello there')
  })

  it('shows the wait clock at 300 ms and removes it 180 ms after the first chunk, not the last', () => {
    render()
    advance(299)
    expect(logo()).toBeNull()
    advance(1)
    expect(rose()).toBeNull()
    expect(status()?.querySelector('.ds-wait-elapsed')).not.toBeNull()
    const shown = logo()
    expect(shown).not.toBeNull()
    expect(status()?.textContent).toContain(i18n.t('waitingForModelResponse', { ns: 'common' }))
    expect(status()?.querySelector('[data-activity-icon="model"]')).not.toBeNull()
    advance(180)
    render({ live: 'A' })
    advance(100)
    render({ live: 'AB' })
    advance(79)
    expect(logo()).toBe(shown)
    advance(1)
    expect(logo()).toBeNull()
  })

  it('does not restart first-chunk waiting during reasoning', () => {
    render()
    advance(300)
    expect(logo()).not.toBeNull()
    render({ liveReasoning: 'Considering alternatives' })
    expect(host.querySelectorAll('.ds-turn-identity')).toHaveLength(1)
    expect(rose()).toBeNull()
    expect(host.querySelector('.ds-first-rose')).toBeNull()
    expect(status()?.querySelector('[data-activity-icon="thinking"]')).not.toBeNull()
    advance(500)
    expect(status()?.getAttribute('data-turn-rose')).toBe('thinking')
    expect(status()?.textContent).toContain(i18n.t('thinkingNow', { ns: 'common' }))
  })

  it('removes the first-token owner immediately when a dedicated review takes over', () => {
    render()
    advance(300)
    expect(status()).not.toBeNull()
    render({ blocks: [{ kind: 'approval_review', id: 'review', turnId: 'rose', approvalId: 'a',
      reviewId: 'r', status: 'in-progress', summary: 'Review update' }] })
    expect(host.querySelector('.ds-first-rose')).toBeNull()
    expect(status()).toBeNull()
  })

  it('retains tool progress and the distinct model wait after a tool finishes', () => {
    const tool = { kind: 'tool', id: 'tool', turnId: 'rose', summary: 'run' } as const
    render({ blocks: [{ ...tool, status: 'running' }] })
    expect(status()?.getAttribute('data-turn-rose')).toBe('working')
    render({ blocks: [{ ...tool, status: 'success' }] })
    advance(600)
    expect(status()?.getAttribute('data-turn-rose')).toBe('thinking')
    expect(status()?.textContent).toContain(i18n.t('waitingForModelResponse', { ns: 'common' }))
    expect(logo()).not.toBeNull()
    expect(rose()).toBeNull()
  })

  it('pulses only for new failures, then follows remaining parallel work and model fallback', () => {
    const tool = { kind: 'tool', id: 'one', turnId: 'rose', summary: 'run', status: 'running' } as const
    const other = { ...tool, id: 'two' }
    const failed = { ...tool, status: 'error' } as const
    render({ blocks: [tool, other] })
    render({ blocks: [failed, other] })
    expect(status()?.getAttribute('data-turn-rose')).toBe('error')
    advance(500)
    render({ blocks: [{ ...failed }, other] })
    advance(400)
    expect(status()?.getAttribute('data-turn-rose')).toBe('working')
    render({ blocks: [failed, { ...other, status: 'error' }] })
    expect(status()?.getAttribute('data-turn-rose')).toBe('error')
    advance(900)
    expect(status()?.getAttribute('data-turn-rose')).toBe('thinking')
  })

  it('does not replay already failed tools or infer a final result on stop', () => {
    const blocks = [{ kind: 'tool', id: 'old', summary: 'run', status: 'error' } as const]
    render({ blocks })
    expect(status()?.getAttribute('data-turn-rose')).toBe('thinking')
    render({ blocks, isProcessing: false })
    expect(rose()).toBeNull()
  })

  it('uses only the live backoff signal, not prior tool results', () => {
    const blocks = [{ kind: 'tool', id: 'ok', summary: 'run', status: 'success' } as const]
    vi.mocked(useTurnRoseSignal).mockReturnValue('waiting')
    render({ blocks })
    expect(useTurnRoseSignal).toHaveBeenCalledWith(undefined, 'rose', true)
    expect(status()?.getAttribute('data-turn-rose')).toBe('waiting')
    vi.mocked(useTurnRoseSignal).mockReturnValue(undefined)
    render({ blocks })
    expect(status()?.getAttribute('data-turn-rose')).toBe('thinking')
  })

  it.each(['done', 'error'] as const)('shows %s only during the fresh terminal signal', (signal) => {
    render({ live: 'Answer' })
    expect(rose()).toBeNull()
    vi.mocked(useTurnRoseSignal).mockReturnValue(signal)
    render({ isProcessing: false })
    expect(status()).toBeNull()
    const result = host.querySelector('.ds-turn-rose-result[role="status"][aria-live="polite"]')
    expect(result?.querySelector('canvas')).toBeNull()
    expect(result?.querySelector('svg')).not.toBeNull()
    expect(result?.textContent).toBe(i18n.t(signal === 'done' ? 'executionTaskStatus.succeeded' : 'executionTaskStatus.failed', { ns: 'common' }))
    vi.mocked(useTurnRoseSignal).mockReturnValue(undefined)
    render({ isProcessing: false })
    expect(rose()).toBeNull()
  })

  it('cancels pending entry if processing stops without content', () => {
    render()
    advance(299)
    render({ isProcessing: false })
    advance(600)
    expect(logo()).toBeNull()
    expect(stroke).not.toHaveBeenCalled()
  })

  it('keeps the logo with reduced motion and skips the exit animation', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
    render()
    advance(300)
    expect(logo()).not.toBeNull()
    expect(stroke).not.toHaveBeenCalled()
    render({ live: 'Answer' })
    expect(logo()).toBeNull()
  })
})
