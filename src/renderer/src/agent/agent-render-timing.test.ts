import { afterEach, expect, it, vi } from 'vitest'
import { defaultKunRuntimeSettings, type AppSettingsV1 } from '@shared/app-settings'
import { agentRenderTiming, agentTextReceived, bindAgentSend, observeAgentPaint, percentiles } from './agent-render-timing'
import { dispatchKunRuntimeEvents, dispatchKunRuntimeEvent } from './kun-mapper-events'
import { KunRuntimeProvider } from './kun-runtime'
import { rendererRuntimeClient } from './runtime-client'
import type { ThreadEventSink } from './types'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('times actual POST to first nonblank nonchild text even if it beats the HTTP response', async () => {
  let clock = 1
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.spyOn(rendererRuntimeClient, 'getSettings').mockImplementation(async () => {
    clock = 100
    return { agents: { kun: defaultKunRuntimeSettings() } } as AppSettingsV1
  })
  const sink = { onDeltas: vi.fn(), onSeq: vi.fn() } as unknown as ThreadEventSink
  const text = { kind: 'assistant_text_delta', threadId: 'gui', turnId: 'A', item: { text: 'SECRET' } }
  vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async () => {
    clock = 130
    await dispatchKunRuntimeEvents([{ ...text, kind: 'assistant_reasoning_delta' }, { ...text, child: {} },
      { ...text, item: { text: '  ' } }] as Parameters<typeof dispatchKunRuntimeEvents>[0], sink, vi.fn())
    clock = 165
    await dispatchKunRuntimeEvents([text] as Parameters<typeof dispatchKunRuntimeEvents>[0], sink, vi.fn())
    clock = 180
    return { ok: true, status: 202, body: JSON.stringify({ threadId: 'gui', turnId: 'A' }) }
  })
  await new KunRuntimeProvider().sendUserMessage('gui', 'SECRET', { harnessId: 'codex', inheritHarnessPreferences: false })
  await dispatchKunRuntimeEvent(text as Parameters<typeof dispatchKunRuntimeEvent>[0], sink, vi.fn())
  expect(agentRenderTiming('gui', 'A')).toEqual({ receiveMs: 65 })
  expect(agentRenderTiming('other', 'A')).toEqual({})
})

it('waits for visible DOM text and two frames, ignores hidden and empty shells, and disconnects', () => {
  const doc = Object.assign(new EventTarget(), { hidden: true })
  vi.stubGlobal('document', doc)
  let hit!: (entries: unknown[]) => void
  let changed!: () => void
  const disconnected = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(fn: typeof hit) { hit = fn }
    observe() {} disconnect = disconnected
  })
  vi.stubGlobal('MutationObserver', class {
    constructor(fn: typeof changed) { changed = fn }
    observe() {} disconnect = disconnected
  })
  const frames: (() => void)[] = []
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn))
  const element = { innerText: '', isConnected: true } as HTMLElement
  const now = vi.spyOn(performance, 'now').mockReturnValue(80)
  bindAgentSend('thread', 'B', 10)
  agentTextReceived('thread', 'B')
  observeAgentPaint(element, 'thread', 'B')
  hit([{ isIntersecting: true, intersectionRect: { width: 80, height: 10 } }])
  expect(frames).toHaveLength(0)
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  frames.shift()!()
  expect(frames).toHaveLength(0)
  element.innerText = 'PRIVATE'
  changed(); changed()
  frames.shift()!()
  expect(agentRenderTiming('thread', 'B')).toEqual({ receiveMs: 70 })
  now.mockReturnValue(119)
  frames.shift()!()
  expect(agentRenderTiming('thread', 'B')).toEqual({ receiveMs: 70, visibleMs: 109, paintMs: 39 })
  expect(disconnected).toHaveBeenCalledTimes(2)
})

it('uses nearest ranks and counts measured zero but not missing data or invalid intervals', () => {
  expect(percentiles([null, undefined, NaN, -1])).toBeNull()
  expect(percentiles([null, ...Array.from({ length: 20 }, (_, i) => 19 - i)])).toEqual({ count: 20, p50: 9, p95: 18 })
  expect(percentiles([0])).toEqual({ count: 1, p50: 0, p95: 0 })
})
