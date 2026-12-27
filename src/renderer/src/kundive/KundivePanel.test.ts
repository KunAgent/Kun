// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictationEvent, KundiveConfig, KundiveLiveStatus, KundivePanelApi, KundiveState } from '@shared/kundive'
import { KundivePanel } from './KundivePanel'
import { panelCopy } from './panel-copy'

const selection = { providerId: 'studio', accountId: 'blue', model: 'test-model' }
const drive = { ready: true, speaking: false, instruction: '', partial: '', revision: 0, tentative: false }
const config: KundiveConfig = {
  selection, revision: 8, language: 'en', canOperate: false, state: { phase: 'idle', step: 0 },
  speech: { system: false, ready: true, recipient: 'Mock ASR' },
  models: [{ ...selection, name: 'Test', vision: false }, { ...selection, accountId: 'red', name: 'Test', vision: true }]
}
let root: Root
let reportLive: (status: KundiveLiveStatus) => void
let emit: (state: KundiveState) => void
let dictate: (event: DictationEvent) => void
let reload: () => void
const trackStop = vi.fn()
const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: trackStop }] }))
let volume = 0
class Recorder {
  static isTypeSupported() { return true }
  state = 'inactive'
  onstop?: () => void
  ondataavailable?: (event: { data: Blob }) => void
  start() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['mock']) })
    this.onstop?.()
  }
}
class Audio {
  createAnalyser() { return { getByteTimeDomainData: (data: Uint8Array) => data.fill(128 + volume) } }
  createMediaStreamSource() { return { connect: vi.fn() } }
  async decodeAudioData() { return { duration: 1 } }
  createBufferSource() { return { connect: vi.fn(), start: vi.fn() } }
  async startRendering() { return { getChannelData: () => new Float32Array(100) } }
  async close() {}
}
const synth = Object.assign(new EventTarget(), { getVoices: vi.fn(() => [
  { lang: 'en', localService: false }, { lang: 'en-US', localService: true }
]), speak: vi.fn(), cancel: vi.fn() })

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  volume = 0
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('AudioContext', Audio)
  vi.stubGlobal('OfflineAudioContext', Audio)
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) {} })
  vi.stubGlobal('speechSynthesis', synth)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
  Object.defineProperty(Blob.prototype, 'arrayBuffer', { configurable: true, value: async () => new ArrayBuffer(1) })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  Reflect.deleteProperty(navigator, 'mediaDevices')
  Reflect.deleteProperty(Blob.prototype, 'arrayBuffer')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})
async function mount(overrides: Partial<KundiveConfig> = {}, compact = false) {
  const current = { ...config, ...overrides }
  const api = {
    annotate: vi.fn(async () => {}),
    setLayout: vi.fn(async () => {}),
    config: vi.fn(async () => current), select: vi.fn(async selection => ({ ...current, selection })),
    windows: vi.fn(async () => [{ id: 37, app: 'Fixture', title: 'Notebook' }]),
    permissions: vi.fn(async (_key?: string) => ({ accessibility: true, screen: true, input: true })),
    start: vi.fn(async () => emit({ phase: 'observing', step: 1 })),
    onLive: (fn: typeof reportLive) => { reportLive = fn; return vi.fn() },
    startLive: vi.fn(async () => emit({ phase: 'listening', step: 0, live: true })),
    interruptLive: vi.fn(),
    startDrive: vi.fn(async () => emit({ phase: 'listening', step: 0, drive: { ...drive, ready: false } })),
    pauseDrive: vi.fn(async () => emit({ phase: 'paused', step: 1, drive })),
    stop: vi.fn(async () => emit({ phase: 'stopped', step: 1 })), close: vi.fn(async () => {}),
    approve: vi.fn(async () => {}), resume: vi.fn(async () => {}), openSettings: vi.fn(async () => {}),
    dictate: vi.fn(async () => {}),
    onDictation: (fn: typeof dictate) => { dictate = fn; return vi.fn() },
    transcribe: vi.fn(async () => ({ ok: true as const, text: 'audio draft' })),
    onState: (fn: typeof emit) => { emit = fn; return vi.fn() },
    onConfigChange: (fn: typeof reload) => { reload = fn; return vi.fn() }
  } satisfies KundivePanelApi
  await act(async () => root.render(createElement(KundivePanel, { api })))
  if (!compact) await act(async () => document.querySelector<HTMLButtonElement>('.dive-setup')?.click())
  return api
}

it('opens as a capsule, records until stopped, and keeps the editable draft after collapse', async () => {
  const api = await mount({}, true)
  const tap = async (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
  expect(document.querySelector('textarea')).toBeNull()
  await tap('.dive-record')
  await advance(1200)
  expect(document.querySelector('time')?.textContent).toBe('00:01')
  await tap('.dive-status button')
  expect(api.transcribe).toHaveBeenCalledOnce()
  expect(document.querySelector<HTMLTextAreaElement>('.composer textarea')!.value).toBe('audio draft')
  expect(api.windows).toHaveBeenCalledOnce()
  expect(button('Notebook')).toBeTruthy()
  expect(button('Share & start').disabled).toBe(true)
  await tap('.dive-collapse')
  expect(document.querySelector<HTMLInputElement>('.dive-open')?.value).toBe('audio draft')
  expect(api.start).not.toHaveBeenCalled()
})
function button(text: string) {
  const result = [...document.querySelectorAll('button')].find(el => el.textContent?.includes(text))
  if (!result) throw new Error(`Missing button ${text}: ${document.body.textContent}`)
  return result
}
async function click(text: string) { await act(async () => button(text).click()) }
function type(value: string, el: HTMLTextAreaElement | HTMLInputElement = document.querySelector('textarea')!) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function check(text: string) {
  const label = [...document.querySelectorAll('label')].find(el => el.textContent?.includes(text))!
  act(() => label.querySelector('input')!.click())
}
async function prepare() {
  await click('List windows')
  await click('Notebook')
  await click('Check permissions')
  type('Rename to Report')
}
async function key(type: 'keydown' | 'keyup', code = 'Space', el: EventTarget = window) {
  await act(async () => { el.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true, ctrlKey: true, shiftKey: true })) })
}
async function advance(ms: number) { await act(async () => vi.advanceTimersByTimeAsync(ms)) }

describe('ASR Live', () => {
  const system = { ...config.speech, system: true }
  const listening: KundiveState = { phase: 'listening', live: true, step: 0, asrLive: 'idle', drive }
  async function chooseWindow() {
    await click('List windows')
    await click('Notebook')
    await click('Check permissions')
  }

  it('binds background, wake and snapshot grants to one ASR call and shows only its timing', async () => {
    const api = await mount({ speech: system, models: [{ ...selection, name: 'Vision', vision: true }] })
    await click('Live')
    await chooseWindow()
    expect(document.body.textContent).not.toContain('Remember window snapshots')
    check('Window snapshot')
    check('Remember window snapshots')
    check('before each local command')
    check('Keep mic and selected window')
    expect(button('Start Live').disabled).toBe(true)
    check('Listen continuously')
    api.startDrive.mockImplementationOnce(async () => emit({ ...listening, keepListening: true, drive: {
      ...drive, wakeWord: true, frameCount: 2, latency: { lastMs: 180, meanMs: 230, samples: 3 }
    } }))
    await click('Start Live')
    expect(api.startDrive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      windowId: 37, selection, rememberFrames: true, image: true, wakeWord: true, keepListening: true
    }))
    expect(document.body.textContent).toContain('Background mic')
    expect(document.body.textContent).toContain('F8')
    expect(document.body.textContent).toContain('180 ms · avg 230 ms (n=3)')
    await click('Stop')
    await chooseWindow()
    check('Window snapshot')
    expect(document.body.textContent).not.toContain('180 ms')
    expect(document.querySelectorAll('.live-consent input:checked')).toHaveLength(1) // speak only
    expect(button('Start Live').disabled).toBe(true)
  })

  it('offers a normal model without starting audio and keeps interrupted call words out of the draft', async () => {
    const api = await mount({ speech: system })
    type('keep this draft')
    await click('Live')
    expect(button('ASR').getAttribute('aria-pressed')).toBe('true')
    expect(button('Operate').disabled).toBe(true)
    expect(api.windows).not.toHaveBeenCalled()
    expect(api.permissions).not.toHaveBeenCalled()
    await chooseWindow()
    expect(document.body.textContent).not.toContain('Window snapshot')
    check('Redacted controls')
    expect(button('Start Live').disabled).toBe(true)
    check('Listen continuously')
    expect(api.startDrive).not.toHaveBeenCalled()
    api.startDrive.mockImplementationOnce(async () => emit(listening))
    await click('Start Live')
    expect(api.startDrive).toHaveBeenCalledExactlyOnceWith({ windowId: 37, selection, mode: 'guide', revision: 8,
      controls: true, image: false, language: 'en', asrLive: { microphone: true, speak: true } })
    act(() => emit({ ...listening, drive: { ...drive, speaking: true, partial: 'private words' } }))
    expect(document.querySelector('.drive-transcript')?.textContent).toBe('private words')
    act(() => emit({ ...listening, step: 1, asrLive: 'playing', message: 'local answer' }))
    expect(document.body.textContent).toContain('local answer')
    expect(document.body.textContent).not.toContain('Frames sent')
    api.pauseDrive.mockImplementationOnce(async () => emit(listening))
    await click('Interrupt')
    expect(api.pauseDrive).toHaveBeenCalledOnce()
    expect(api.interruptLive).not.toHaveBeenCalled()
    expect(api.stop).not.toHaveBeenCalled()
    act(() => emit({ ...listening, step: 1, asrLive: 'unavailable', message: 'captions only' }))
    expect(document.body.textContent).toContain('No local voice')
    expect(document.body.textContent).toContain('captions only')
    await key('keydown', 'Escape')
    expect(api.stop).toHaveBeenCalledOnce()
    expect(document.querySelector('.live-consent:disabled')).not.toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('header button')!.click())
    expect(document.querySelector<HTMLTextAreaElement>('.composer textarea')?.value).toBe('keep this draft')
    expect(api.startLive).not.toHaveBeenCalled()
    expect(api.transcribe).not.toHaveBeenCalled()
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(synth.speak).not.toHaveBeenCalled()
  })

  it('keeps WebRTC grants separate and requires final ASR text to approve an operation', async () => {
    const api = await mount({ speech: system, canOperate: true, liveAccounts: [
      { providerId: 'official', accountId: 'studio', name: 'OpenAI', model: 'gpt-live-1.2' }
    ] }, true)
    await click('Live')
    await click('Request')
    await click('Notebook')
    check('Continuous microphone')
    check('Selected window')
    await click('ASR')
    expect(document.querySelector('.live-consent:disabled')).not.toBeNull()
    await chooseWindow()
    expect(api.windows.mock.calls).toEqual([['live'], []])
    check('Redacted controls')
    check('Listen continuously')
    await click('Operate')
    expect(button('Start Live').disabled).toBe(true)
    check('Redacted controls')
    check('Read replies aloud')
    check('Listen continuously')
    api.startDrive.mockImplementationOnce(async () => emit({ ...listening, asrLive: 'captions' }))
    await click('Start Live')
    expect(api.startDrive).toHaveBeenCalledExactlyOnceWith({ windowId: 37, selection, mode: 'operate', revision: 8,
      controls: true, image: false, language: 'en', asrLive: { microphone: true, speak: false } })
    const accepted = { ...drive, instruction: 'set title to Report', revision: 1 }
    const proposal: KundiveState = { ...listening, asrLive: 'captions', phase: 'approval', step: 1, drive: accepted,
      approvalId: 'once', expiresAt: Date.now() + 30_000, action: { kind: 'setText', label: 'Title', text: 'Report' } }
    act(() => emit({ ...proposal, drive: { ...accepted, tentative: true } }))
    expect(button('Approve once').disabled).toBe(true)
    act(() => emit(proposal))
    await click('Approve once')
    await click('Approve once')
    expect(api.approve).toHaveBeenCalledExactlyOnceWith('once')
    expect(api.startLive).not.toHaveBeenCalled()
  })

  it('requires a separate snapshot grant, and allows a vision-only chat without control access', async () => {
    const api = await mount({ speech: system, selection: config.models[1] }, true)
    await click('Live')
    api.permissions.mockResolvedValue({ screen: true, accessibility: false, input: false })
    await chooseWindow()
    check('Window snapshot')
    check('Listen continuously')
    await click('Start Live')
    expect(api.startDrive).toHaveBeenCalledWith(expect.objectContaining({ mode: 'guide', controls: false, image: true }))
    expect(api.startLive).not.toHaveBeenCalled()
  })
})

describe('WebRTC Live', () => {
  const account = { providerId: 'official', accountId: 'studio', name: 'OpenAI', model: 'gpt-live-1.2' as const }
  async function consent() {
    await click('Request')
    await click('Notebook')
    expect(button('Start Live').disabled).toBe(true)
    check('Continuous microphone')
    expect(button('Start Live').disabled).toBe(true)
    check('Selected window')
    expect(button('Start Live').disabled).toBe(false)
  }

  it('does not fall back to the planner, ASR or a microphone when Live is unavailable', async () => {
    const api = await mount({}, true)
    await click('Live')
    expect(document.body.textContent).toContain('direct OpenAI API key')
    expect(api.permissions).not.toHaveBeenCalled()
    expect(api.windows).not.toHaveBeenCalled()
    expect(api.startLive).not.toHaveBeenCalled()
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('requires two fresh grants, shows only call-local captions, and interrupts without stopping', async () => {
    const api = await mount({ liveAccounts: [account], models: [] }, true)
    await click('Live')
    expect(api.windows).not.toHaveBeenCalled()
    await consent()
    expect(api.permissions).toHaveBeenCalledWith('live-screen')
    expect(api.windows).toHaveBeenCalledWith('live')
    await click('Notebook')
    await click('Notebook')
    expect(button('Start Live').disabled).toBe(true)
    check('Continuous microphone')
    check('Selected window')
    await click('Start Live')
    expect(api.startLive).toHaveBeenCalledExactlyOnceWith({ windowId: 37, revision: 8,
      selection: { providerId: 'official', accountId: 'studio', model: 'gpt-live-1.2' }, microphone: true, image: true })
    expect(button('Interrupt').disabled).toBe(true)
    act(() => reportLive({ ready: true, interrupted: false, speaking: false, frames: 7, input: 'question', output: 'reply' }))
    expect(document.body.textContent).toContain('Frames sent 7')
    expect(document.body.textContent).toContain('question')
    await click('Interrupt')
    expect(api.interruptLive).toHaveBeenCalledOnce()
    expect(api.stop).not.toHaveBeenCalled()
    await key('keydown', 'Escape')
    expect(api.stop).toHaveBeenCalledOnce()
    expect(document.body.textContent).not.toContain('question')
    expect(document.querySelector('.live-consent:disabled')).not.toBeNull()
    expect(api.start).not.toHaveBeenCalled()
    expect(api.startDrive).not.toHaveBeenCalled()
    expect(api.transcribe).not.toHaveBeenCalled()
    expect(api.select).not.toHaveBeenCalled()
  })

  const system = { ...config.speech, system: true }
  const ready = { ready: true, interrupted: false, speaking: false, frames: 3, input: 'cloud words', output: 'live voice' }

  it('requires separate planner consent for rehearsal and never upgrades a normal build', async () => {
    const api = await mount({ liveAccounts: [account], speech: system }, true)
    await click('Live')
    expect(button('Chat only').getAttribute('aria-pressed')).toBe('true')
    expect(button('Operate').disabled).toBe(true)
    await consent()
    await click('Rehearse')
    expect(button('Start Live').disabled).toBe(true)
    expect(document.querySelector('.sharing')?.textContent).toContain('studio / blue / test-model')
    expect(document.querySelector('.sharing')?.textContent).not.toContain('image')
    check('Use system speech')
    await click('Chat only')
    await click('Rehearse')
    expect(button('Start Live').disabled).toBe(true)
    check('Use system speech')
    await click('Start Live')
    expect(api.startLive).toHaveBeenCalledExactlyOnceWith({ windowId: 37, revision: 8, microphone: true, image: true,
      selection: { providerId: 'official', accountId: 'studio', model: 'gpt-live-1.2' },
      drive: { mode: 'rehearse', selection, language: 'en', controls: true } })
    act(() => {
      reportLive(ready)
      emit({ live: true, drive: { ...drive, instruction: 'rename' }, phase: 'listening', step: 1,
        action: { kind: 'setText', label: 'Title', text: 'Design' } })
    })
    expect(document.querySelector('.action')?.textContent).toContain('Design')
    expect(document.querySelector('.step button')).toBeNull()
    expect(api.approve).not.toHaveBeenCalled()
    expect(api.startDrive).not.toHaveBeenCalled()
  })

  it.each(['account', 'language', 'speech', 'accessibility', 'input'])('blocks Live control without %s but still allows chat', async missing => {
    const api = await mount({ liveAccounts: [account], canOperate: true,
      ...(missing === 'account' && { models: [config.models[1]] }),
      speech: { ...system, system: missing !== 'speech', ...(missing === 'language' && { languages: [] }) } }, true)
    api.permissions.mockResolvedValue({ screen: true, input: missing !== 'input', accessibility: missing !== 'accessibility' })
    await click('Live')
    await consent()
    await click('Operate')
    expect(document.querySelector<HTMLInputElement>('.live-consent input')!.disabled).toBe(true)
    expect(button('Start Live').disabled).toBe(true)
    await click('Chat only')
    await click('Start Live')
    expect(api.startLive).toHaveBeenCalledExactlyOnceWith({ windowId: 37, revision: 8, microphone: true, image: true,
      selection: { providerId: 'official', accountId: 'studio', model: 'gpt-live-1.2' } })
  })

  it('binds Gemini control to one grant, guards approvals and keeps call words out of the draft', async () => {
    const google = { providerId: 'google', accountId: 'voice', model: 'gemini-live-1' as const }
    const api = await mount({ liveAccounts: [{ ...google, name: 'Gemini' }], speech: system, canOperate: true })
    type('keep this draft')
    await click('Live')
    await consent()
    await click('Operate')
    expect(document.body.textContent).toContain('Google Gemini')
    check('Use system speech')
    await click('Start Live')
    expect(api.startLive).toHaveBeenCalledExactlyOnceWith({ windowId: 37, revision: 8, microphone: true, image: true,
      selection: google, drive: { mode: 'operate', controls: true, selection, language: 'en' } })
    const accepted = { ...drive, instruction: 'private command', revision: 1 }
    const approval: KundiveState = { phase: 'approval', step: 1, live: true, drive: accepted,
      approvalId: 'once', expiresAt: Date.now() + 30_000, action: { kind: 'setText', label: 'Title', text: 'Report' } }
    act(() => { reportLive(ready); emit({ ...approval, drive: { ...accepted, tentative: true } }) })
    expect(button('Approve once').disabled).toBe(true)
    act(() => { emit(approval); reportLive({ ...ready, speaking: true }) })
    expect(button('Approve once').disabled).toBe(true)
    act(() => { reportLive(ready); emit({ ...approval, drive: { ...accepted, speaking: true } }) })
    expect(button('Approve once').disabled).toBe(true)
    act(() => emit(approval))
    expect(document.body.textContent).toContain('private command')
    expect(document.body.textContent).toContain('cloud words')
    expect(document.querySelector('.action')?.textContent).toContain('Report')
    await click('Approve once')
    await click('Approve once')
    expect(api.approve).toHaveBeenCalledExactlyOnceWith('once')
    act(() => emit({ ...approval, approvalId: 'expired', expiresAt: Date.now() + 100 }))
    await advance(600)
    expect(document.querySelector<HTMLButtonElement>('.step button')?.disabled).toBe(true)
    api.pauseDrive.mockImplementationOnce(async () => emit({ live: true, phase: 'paused', step: 1, drive: accepted }))
    await click('Interrupt')
    expect(api.interruptLive).toHaveBeenCalledOnce()
    expect(api.pauseDrive).toHaveBeenCalledOnce()
    await click('Recheck & resume')
    expect(api.resume).toHaveBeenCalledOnce()
    act(() => emit({ live: true, phase: 'listening', step: 1, drive: accepted, verifiedCount: 1, message: 'verified' }))
    expect(document.querySelector('.step')?.textContent).toContain('verified')
    await click('Stop')
    expect(document.body.textContent).not.toMatch(/private command|cloud words/)
    expect(button('Chat only').getAttribute('aria-pressed')).toBe('true')
    await act(async () => document.querySelector<HTMLButtonElement>('header button')!.click())
    expect(document.querySelector<HTMLTextAreaElement>('.composer textarea')?.value).toBe('keep this draft')
    expect(synth.speak).not.toHaveBeenCalled()
  })

  it('can stop during setup and retry without a late rejection clearing the new call', async () => {
    const api = await mount({ liveAccounts: [account] }, true)
    let reject!: (error: Error) => void
    api.startLive.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail }))
    await click('Live')
    await consent()
    await click('Start Live')
    expect(document.body.textContent).toContain('Connecting')
    await key('keydown', 'Escape')
    await consent()
    await click('Start Live')
    await act(async () => reject(new Error('old attempt')))
    expect(api.startLive).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('Connecting')
    act(() => emit({ phase: 'error', code: 'live-timeout', step: 0 }))
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('timeout')
    expect(document.querySelector('.live-consent:disabled')).not.toBeNull()
  })
})

describe('isolated kundive panel', () => {
  it('submits committed text to a local browser approval without a model or a window', async () => {
    const empty = { providerId: '', accountId: '', model: '' }
    const api = await mount({ platform: 'darwin', canOperate: true, models: [], selection: empty,
      catalogUnavailable: true, revision: 0 }, true)
    const input = document.querySelector<HTMLInputElement>('.dive-open')!
    type('  帮我打开浏览器  ', input)
    const enter = async (init: KeyboardEventInit = {}) => act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init }))
    })
    expect(document.querySelector('.dive-detail')?.textContent).toContain('Open default browser')
    expect(document.querySelector('.sharing')).toBeNull()
    await enter({ isComposing: true }); await enter({ repeat: true })
    expect(api.start).not.toHaveBeenCalled()
    await enter()
    expect(api.start).toHaveBeenCalledExactlyOnceWith({ instruction: '帮我打开浏览器', mode: 'operate',
      desktop: true, windowId: 0, controls: true, image: false, selection: empty, revision: 0 })
    expect(api.windows).not.toHaveBeenCalled()
    expect(api.setLayout).not.toHaveBeenCalledWith('expanded')
    const approval = { phase: 'approval' as const, step: 1, approvalId: 'once', expiresAt: Date.now() + 30_000 }
    act(() => emit({ ...approval, action: { kind: 'press', label: 'Button' } }))
    expect(button('Approve once').disabled).toBe(true)
    act(() => emit({ ...approval, action: { kind: 'openBrowser', label: 'Safari' } }))
    expect(document.body.textContent).toContain('Safari')
    expect(document.querySelector('[role=alert]')).toBeNull()
    expect(api.approve).not.toHaveBeenCalled()
    await click('Approve once'); await click('Approve once')
    expect(api.approve).toHaveBeenCalledExactlyOnceWith('once')
  })

  it('shows the desktop recipient before a typed task and keeps screenshots off', async () => {
    const api = await mount({ platform: 'win32', canOperate: true }, true)
    type('把草稿标题改成周报', document.querySelector<HTMLInputElement>('.dive-open')!)
    const scope = document.querySelector('.dive-detail .sharing')?.textContent
    expect(scope).toContain('App names and window titles')
    expect(scope).toContain('studio / blue / test-model')
    expect(api.start).not.toHaveBeenCalled()
    await act(async () => document.querySelector<HTMLButtonElement>('.dive-send')!.click())
    expect(api.start).toHaveBeenCalledExactlyOnceWith({ instruction: '把草稿标题改成周报', mode: 'operate',
      desktop: true, windowId: 0, controls: true, image: false, selection, revision: 8 })
    expect(api.windows).not.toHaveBeenCalled()
    expect(api.approve).not.toHaveBeenCalled()
  })

  it('explains a blocked build on the bar without silently starting a guide', async () => {
    const api = await mount({ platform: 'win32', canOperate: false, operationBlock: 'build' }, true)
    const input = document.querySelector<HTMLInputElement>('.dive-open')!
    type('帮我打开浏览器', input)
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(document.querySelector('.dive-detail [role=alert]')?.textContent).toContain('This Windows build')
    expect(document.querySelector<HTMLButtonElement>('.dive-send')?.disabled).toBe(true)
    expect(api.start).not.toHaveBeenCalled()
    expect(api.windows).not.toHaveBeenCalled()
    expect(api.permissions).not.toHaveBeenCalled()
  })

  it('opens the window list directly after IME commit without selecting or sharing', async () => {
    const api = await mount({}, true)
    const input = document.querySelector<HTMLInputElement>('.dive-open')!
    type('重命名', input)
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })) })
    expect(document.querySelector('textarea')).toBeNull()
    expect(api.windows).not.toHaveBeenCalled()
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(api.setLayout).toHaveBeenLastCalledWith('expanded')
    expect(document.querySelector('textarea')?.value).toBe('重命名')
    expect(button('Guide').getAttribute('aria-pressed')).toBe('true')
    expect(api.windows).toHaveBeenCalledOnce()
    expect(document.querySelector('#setup-next')?.textContent).toContain('Choose a window')
    expect(document.querySelector('.setup-windows bdi')).toBeNull()
    await click('Notebook')
    expect(document.querySelector('#setup-next')?.textContent).toContain('Check permissions')
    await click('Check permissions')
    expect(document.querySelector('#setup-next')?.textContent).toContain('Select what to share')
    expect(document.querySelector('.scope input:checked')).toBeNull()
    expect(api.start).not.toHaveBeenCalled()
  })
  it('allows another list request after failure or an empty result without losing the instruction', async () => {
    const api = await mount({}, true)
    api.windows.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([])
    type('Find title', document.querySelector<HTMLInputElement>('.dive-open')!)
    await act(async () => document.querySelector<HTMLButtonElement>('.dive-send')!.click())
    expect(document.querySelector('[role=alert]')?.textContent).toContain('Unavailable')
    await click('List windows')
    expect(document.body.textContent).toContain('No available windows')
    await click('List windows'); await click('Notebook')
    expect(document.querySelector('textarea')?.value).toBe('Find title')
    expect(api.start).not.toHaveBeenCalled()
  })
  it.each(['ctrlKey', 'metaKey'])('gates %s + Enter on consent, length and completed composition', async modifier => {
    const api = await mount()
    await prepare()
    const enter = async (init: KeyboardEventInit = {}) => act(async () => {
      document.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', bubbles: true, [modifier]: true, ...init
      }))
    })
    await enter()
    check('Redacted controls')
    await enter({ [modifier]: false })
    await enter({ isComposing: true })
    await enter({ keyCode: 229 })
    await enter({ repeat: true })
    type('  '); await enter()
    type('名'.repeat(4001)); await enter()
    expect(api.start).not.toHaveBeenCalled()
    type('名'.repeat(4000)); await enter()
    expect(api.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      instruction: '名'.repeat(4000), controls: true, image: false, mode: 'guide', windowId: 37
    }))
  })
  it('cancels the active approval before returning to edit', async () => {
    const api = await mount({ canOperate: true })
    await prepare(); await click('Operate'); check('Redacted controls'); await click('Share & start')
    expect(document.querySelector('.hud-progress')).toBeTruthy()
    act(() => emit({ phase: 'approval', step: 1, approvalId: 'edit', expiresAt: Date.now() + 3000,
      action: { kind: 'setText', label: 'Title', text: 'Report' } }))
    await click('Edit')
    expect(api.stop).toHaveBeenCalledOnce()
    expect(api.approve).not.toHaveBeenCalled()
    expect(document.querySelector('textarea')?.value).toBe('Rename to Report')
  })
  it('checks macOS setup on expansion and returns from Settings without opting into sharing', async () => {
    const api = await mount({ platform: 'darwin', canOperate: true }, true)
    expect(api.permissions).not.toHaveBeenCalled()
    api.permissions.mockResolvedValueOnce({ accessibility: false, screen: false, input: false })
    await act(async () => document.querySelector<HTMLButtonElement>('.dive-setup')!.click())
    expect(api.permissions).toHaveBeenCalledExactlyOnceWith('setup')
    expect(button('Request Accessibility')).toBeTruthy()
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(document.querySelector<HTMLInputElement>('.scope input')?.disabled).toBe(false)
    expect(document.querySelector<HTMLInputElement>('.scope input')?.checked).toBe(false)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(api.permissions).toHaveBeenCalledTimes(2)
    await click('Operate')
    expect(api.permissions).toHaveBeenLastCalledWith('setup-input')
    expect(api.start).not.toHaveBeenCalled()
  })
  it('mounts inert, checks only on demand, separates same-name accounts and submits just the permitted snapshot', async () => {
    const api = await mount()
    expect(api.permissions).not.toHaveBeenCalled()
    expect(api.windows).not.toHaveBeenCalled()
    expect(api.select).not.toHaveBeenCalled()
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(button('Operate').disabled).toBe(true)
    expect(document.body.textContent).toContain('Read only')
    await click('Planning model')
    type('red', document.querySelector<HTMLInputElement>('input[type=search]')!)
    expect(document.querySelectorAll('.results button')).toHaveLength(1)
    await click('studio / red')
    expect(api.select).toHaveBeenCalledWith({ ...selection, accountId: 'red' })
    api.permissions.mockResolvedValue({ screen: true, accessibility: false, input: false })
    await prepare()
    expect(api.permissions).toHaveBeenCalledWith()
    expect(button('Share').disabled).toBe(true)
    await click('Request Accessibility')
    expect(api.permissions).toHaveBeenLastCalledWith('accessibility')
    check('Window snapshot')
    expect(api.start).not.toHaveBeenCalled()
    await click('Share & start')
    expect(api.start).toHaveBeenCalledWith({ mode: 'guide', windowId: 37, selection: { ...selection, accountId: 'red' },
      revision: 8, controls: false, image: true, instruction: 'Rename to Report' })
    await click('Stop')
    expect(api.stop).toHaveBeenCalledOnce()
    expect(button('Share').disabled).toBe(true)
  })
  it('keeps text models image-free, supports rehearsal and never approves a preview', async () => {
    const api = await mount({ speech: { system: false, ready: false, recipient: '' } })
    await click('Set up dictation')
    expect(api.openSettings).toHaveBeenCalledWith('speechToText')
    await prepare()
    await click('Rehearse')
    check('Redacted controls')
    expect(document.body.textContent).not.toContain('Window snapshot')
    await click('Share & start')
    expect(api.start).toHaveBeenCalledWith(expect.objectContaining({ mode: 'rehearse', controls: true, image: false }))
    act(() => emit({ phase: 'guiding', step: 1, action: { kind: 'setText', label: 'Title', text: 'Report' },
      preview: [{ kind: 'press', label: 'Word wrap', desired: true }] }))
    const actions = document.querySelectorAll('.step .action')
    expect(actions).toHaveLength(2)
    expect(actions[0].textContent).toContain('Title')
    expect(actions[1].textContent).toContain('Word wrap')
    expect(document.querySelector('.hud-actions .primary')).toBeNull()
    expect(api.approve).not.toHaveBeenCalled()
  })
  it('requires a new window, new scope and explicit consent to include a previous reply', async () => {
    const api = await mount({ canOperate: true })
    await prepare()
    check('Redacted controls')
    await click('Share & start')
    act(() => emit({ phase: 'done', step: 1, message: 'First answer' }))
    expect(document.querySelector('.hud-result')?.textContent).toContain('First answer')
    await click('View result')
    expect(document.body.textContent).toContain('previous window is no longer shared')
    api.windows.mockResolvedValue([{ id: 42, app: 'Other', title: 'Outline' }])
    await click('List windows'); await click('Outline')
    type('Compare these')
    expect(document.querySelector('.sharing')!.textContent).not.toContain('Previous reply')
    check('Include the reply')
    expect(document.querySelector('.sharing')!.textContent).toContain('Previous reply')
    expect(button('Share & start').disabled).toBe(true)
    await click('Operate')
    expect(document.body.textContent).not.toContain('Include the reply')
    await click('Guide')
    expect(document.querySelector('.sharing')!.textContent).not.toContain('Previous reply')
    check('Include the reply')
    check('Redacted controls')
    expect(api.start).toHaveBeenCalledOnce()
    await click('Share & start')
    expect(api.start).toHaveBeenLastCalledWith({ mode: 'guide', instruction: 'Compare these', selection,
      revision: 8, controls: true, image: false, includePrevious: true, windowId: 42 })
    expect(JSON.stringify(api.start.mock.calls)).not.toContain('First answer')
    expect(api.approve).not.toHaveBeenCalled()
  })
  it('requires input monitoring, binds one approval to one step, expires and resumes only by hand', async () => {
    const api = await mount({ canOperate: true })
    api.permissions.mockResolvedValueOnce({ screen: true, accessibility: true, input: false })
    await prepare()
    await click('Operate')
    check('Redacted controls')
    expect(button('Share').disabled).toBe(true)
    await click('Request Input monitoring')
    check('Redacted controls')
    await click('Share & start')
    const step: KundiveState = { phase: 'approval', step: 1, approvalId: 'once', expiresAt: Date.now() + 3000,
      action: { kind: 'setText', label: 'Title', text: 'Report' } }
    act(() => emit({ ...step, script: { position: 1, total: 2 } }))
    expect(document.querySelector('.hud-phase .step-number')?.textContent).toBe('1/2')
    expect(api.approve).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Notebook')
    await click('Approve once')
    await click('Approve once')
    expect(api.approve).toHaveBeenCalledExactlyOnceWith('once')
    act(() => emit({ ...step, approvalId: 'two', step: 2, script: { position: 2, total: 2 },
      action: { kind: 'press', label: 'Word wrap', desired: true } }))
    expect(document.querySelector('.hud-phase .step-number')?.textContent).toBe('2/2')
    expect(document.querySelector('.step .action')?.textContent).not.toContain('Report')
    await advance(4000)
    expect(button('Approval expired').disabled).toBe(true)
    act(() => emit({ phase: 'paused', step: 2 }))
    expect(api.resume).not.toHaveBeenCalled()
    await click('Recheck & resume')
    expect(api.resume).toHaveBeenCalledOnce()
    await key('keydown', 'Escape')
    await key('keydown', 'Escape')
    expect(api.stop).toHaveBeenCalledOnce()
  })
  it('does not use an invalid model or silently select a fallback', async () => {
    const api = await mount({ models: [] })
    expect(button('Hold').disabled).toBe(true)
    await click('Set up provider')
    expect(api.openSettings).toHaveBeenCalledWith('providers')
    expect(api.select).not.toHaveBeenCalled()
  })
  it('releases to an editable WAV transcript, never to planning; supports session keys', async () => {
    const api = await mount()
    const select = document.querySelector('select')!
    act(() => {
      select.value = 'KeyM'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await key('keydown', 'KeyM')
    await advance(900)
    expect(api.transcribe).not.toHaveBeenCalled()
    await key('keyup', 'KeyM')
    expect(trackStop).toHaveBeenCalledOnce()
    expect(api.transcribe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mimeType: 'audio/wav', durationMs: 900 }))
    expect(document.querySelector('textarea')!.value).toBe('audio draft')
    type('edited')
    expect(document.querySelector('textarea')!.value).toBe('edited')
    expect(api.start).not.toHaveBeenCalled()
  })
  it('discards a late mic grant and cancels on blur, close, pagehide and config invalidation', async () => {
    const api = await mount()
    let grant!: () => void
    getUserMedia.mockImplementationOnce(() => new Promise(resolve => { grant = () => resolve({ getTracks: () => [{ stop: trackStop }] }) }))
    const hold = () => key('keydown', 'Space', button('Hold'))
    await hold()
    await key('keyup')
    await act(async () => grant())
    expect(trackStop).toHaveBeenCalledOnce()
    for (const cancel of [() => { window.dispatchEvent(new Event('blur')) }, () => { window.dispatchEvent(new Event('pagehide')) },
      () => reload(), () => document.querySelector<HTMLButtonElement>('.close')!.click()]) {
      await hold()
      await advance(800)
      await act(async () => cancel())
      await key('keyup')
    }
    expect(trackStop).toHaveBeenCalledTimes(5)
    expect(api.close).toHaveBeenCalledOnce()
    expect(api.transcribe).not.toHaveBeenCalled()
  })
  it('discards lost pointer capture but transcribes an intentional release', async () => {
    const api = await mount()
    const mic = button('Hold')
    mic.setPointerCapture = vi.fn()
    async function pointer(type: string) {
      await act(async () => {
        mic.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true }), { pointerId: 5, isPrimary: true }))
      })
    }
    await pointer('pointerdown')
    await advance(850)
    await pointer('lostpointercapture')
    expect(api.transcribe).not.toHaveBeenCalled()
    await pointer('pointerdown')
    await advance(850)
    await pointer('pointerup')
    await pointer('lostpointercapture')
    expect(api.transcribe).toHaveBeenCalledOnce()
    expect(trackStop).toHaveBeenCalledTimes(2)
  })
  it('keeps typing available without microphone access or local synthesis', async () => {
    synth.getVoices.mockReturnValueOnce([{ lang: 'en', localService: false }])
    const api = await mount()
    expect(document.body.textContent).toContain('No local voice')
    getUserMedia.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
    await key('keydown', 'Space', button('Hold'))
    expect(document.body.textContent).toContain('Mic denied')
    await prepare()
    check('Redacted controls')
    expect(button('Share').disabled).toBe(false)
    expect(api.transcribe).not.toHaveBeenCalled()
    expect(synth.speak).not.toHaveBeenCalled()
  })
  it('ignores late transcription after cancellation', async () => {
    const api = await mount()
    let finish!: () => void
    api.transcribe.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true, text: 'late' }) }))
    await key('keydown', 'Space', button('Hold'))
    await advance(900)
    await key('keyup')
    await click('Cancel')
    expect(api.stop).toHaveBeenCalledOnce()
    await act(async () => finish())
    expect(document.querySelector('textarea')!.value).toBe('')
  })
  it('segments opt-in continuous voice locally and never submits or approves', async () => {
    const api = await mount()
    await prepare()
    check('Redacted controls')
    await click('Continuous voice')
    await advance(400)
    volume = 15
    await advance(500)
    volume = 0
    await advance(1100)
    expect(api.transcribe).toHaveBeenCalledOnce()
    expect(document.querySelector('textarea')!.value).toContain('audio draft')
    await advance(500)
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(api.start).not.toHaveBeenCalled()
    await click('Share & start')
    expect(api.start).toHaveBeenCalledOnce()
    await advance(500)
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    act(() => emit({ phase: 'done', step: 1, message: 'Done' }))
    await advance(500)
    expect(getUserMedia).toHaveBeenCalledTimes(3)
    expect(button('List windows')).toBeTruthy()
    await key('keydown', 'Escape')
    await advance(4000)
    expect(trackStop).toHaveBeenCalledTimes(3)
    expect(api.approve).not.toHaveBeenCalled()
    expect(api.transcribe).toHaveBeenCalledOnce()
  })
  it('reads new replies only with an explicitly enabled local voice', async () => {
    await mount()
    act(() => emit({ phase: 'done', step: 1, message: 'First' }))
    expect(synth.speak).not.toHaveBeenCalled()
    await click('View result')
    check('Read replies')
    expect(synth.speak).not.toHaveBeenCalled()
    act(() => emit({ phase: 'guiding', step: 1, message: 'Next' }))
    act(() => emit({ phase: 'done', step: 1, message: 'Next' }))
    expect(synth.speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ voice: { lang: 'en-US', localService: true } }))
    act(() => { window.dispatchEvent(new Event('blur')) })
    expect(synth.cancel).toHaveBeenCalledOnce()
  })
  it('supports all seven application languages and defaults to English', () => {
    for (const lang of ['zh', 'ja', 'ko', 'hi', 'ru', 'th', 'en']) {
      expect(panelCopy(lang).lang).toBe(lang)
      expect(Object.values(panelCopy(lang).t).every(Boolean)).toBe(true)
    }
    expect(panelCopy('zh-CN').lang).toBe('zh')
    expect(panelCopy('other').lang).toBe('en')
  })
})

describe('macOS streaming dictation', () => {
  const speech = { system: true, ready: false, recipient: '' }
  const emitSpeech = (event: DictationEvent) => act(() => dictate(event))
  const tap = async (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
  const hasMarks = Object.keys(import.meta.glob('../../../shared/kundive-annotation.ts')).length > 0
  it.runIf(hasMarks)('draws locally on Enter without a model or sharing and clears on Escape', async () => {
    const api = await mount({ models: [] }, true)
    const input = document.querySelector<HTMLInputElement>('.dive-open')!
    type('帮我画个圆', input)
    const enter = (isComposing: boolean) => act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing }))
    })
    await enter(true)
    expect(api.annotate).not.toHaveBeenCalled()
    await enter(false)
    expect(api.annotate).toHaveBeenCalledExactlyOnceWith({ shape: 'circle' })
    expect(api.windows).not.toHaveBeenCalled()
    expect(api.start).not.toHaveBeenCalled()
    expect(input.value).toBe('')
    await key('keydown', 'Escape')
    expect(api.annotate).toHaveBeenLastCalledWith({ shape: 'clear' })
  })
  it.runIf(hasMarks)('draws only completed desktop dictation and collapses the panel', async () => {
    const api = await mount({ speech, models: [], platform: 'darwin' })
    await click('Full desktop')
    await tap('.dive-collapse')
    await tap('.dive-record')
    emitSpeech({ id: 1, type: 'ready' })
    emitSpeech({ id: 1, type: 'partial', text: '帮我画个圆' })
    expect(api.annotate).not.toHaveBeenCalled()
    await tap('.dive-status button')
    await act(async () => dictate({ id: 1, type: 'final', text: '帮我画个圆。', finished: true }))
    expect(api.annotate).toHaveBeenCalledExactlyOnceWith({ shape: 'circle' })
    expect(api.start).not.toHaveBeenCalled()
    await tap('.dive-clear')
    expect(api.annotate).toHaveBeenLastCalledWith({ shape: 'clear' })
  })
  async function prepareCommand() {
    const api = await mount({ canOperate: true, speech })
    await click('List windows'); await click('Notebook')
    await click('Operate'); await click('Check permissions')
    expect(button('Speak & send').disabled).toBe(true)
    check('Redacted controls')
    await click('Speak & send')
    emitSpeech({ id: 1, type: 'ready' })
    return api
  }

  it('dictates before picking a model, replaces interim text, and cancels a retake without losing the draft', async () => {
    const api = await mount({ speech, models: [] }, true)
    await tap('.dive-record')
    expect(api.dictate).toHaveBeenCalledExactlyOnceWith({ id: 1, action: 'begin' })
    act(() => window.dispatchEvent(new Event('blur')))
    expect(api.dictate).toHaveBeenCalledOnce() // permission dialog before recording
    emitSpeech({ id: 1, type: 'ready' })
    emitSpeech({ id: 1, type: 'partial', text: '标题' })
    expect(document.querySelector('output')?.textContent).toBe('标题')
    emitSpeech({ id: 1, type: 'partial', text: '标题在那' })
    expect(document.querySelector('output')?.textContent).toBe('标题在那')
    await tap('.dive-status button')
    expect(api.dictate).toHaveBeenLastCalledWith({ id: 1, action: 'finish' })
    emitSpeech({ id: 1, type: 'final', text: '标题在哪里？', finished: true })
    expect(document.querySelector('textarea')!.value).toBe('标题在哪里？')
    expect(api.windows).not.toHaveBeenCalled()
    expect(document.querySelector('#setup-next')?.textContent).toContain('Set up provider')
    await click('Record again')
    emitSpeech({ id: 2, type: 'ready' })
    emitSpeech({ id: 2, type: 'partial', text: '取消这段' })
    await key('keydown', 'Escape')
    expect(api.dictate).toHaveBeenLastCalledWith({ id: 2, action: 'cancel' })
    emitSpeech({ id: 2, type: 'final', text: '取消这段', finished: true })
    expect(document.querySelector('textarea')!.value).toBe('标题在哪里？')
    expect(api.start).not.toHaveBeenCalled()
    expect(api.transcribe).not.toHaveBeenCalled()
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('sends one final instruction to the selected window after a pause, with no voice approval', async () => {
    const api = await prepareCommand()
    emitSpeech({ id: 1, type: 'partial', text: 'Change the' })
    await advance(1200)
    emitSpeech({ id: 1, type: 'partial', text: 'Change the title' })
    await advance(1000)
    expect(document.querySelector('textarea')!.value).toBe('Change the title')
    expect(document.querySelector('textarea')!.readOnly).toBe(true)
    expect(api.dictate).toHaveBeenCalledOnce()
    await advance(700)
    expect(api.dictate).toHaveBeenLastCalledWith({ id: 1, action: 'finish' })
    expect(api.start).not.toHaveBeenCalled()
    const final = { id: 1, type: 'final' as const, text: 'Change the title to Report', finished: true }
    await act(async () => { dictate(final); dictate(final) })
    expect(api.start).toHaveBeenCalledExactlyOnceWith({
      instruction: final.text, windowId: 37, mode: 'operate', selection, revision: 8, controls: true, image: false
    })
    act(() => emit({ phase: 'approval', step: 1, approvalId: 'once', expiresAt: Date.now() + 3000,
      action: { kind: 'setText', label: 'Title', text: 'Report' } }))
    expect(button('Approve once').disabled).toBe(false)
    expect(api.approve).not.toHaveBeenCalled()
    expect(api.transcribe).not.toHaveBeenCalled()
    act(() => emit({ phase: 'error', step: 1, code: 'stale' }))
    expect(document.querySelector('textarea')!.value).toBe(final.text)
  })

  it('never shares an unexpected recognition end, an old result after blur, or provider audio without opting in', async () => {
    const api = await prepareCommand()
    emitSpeech({ id: 1, type: 'final', text: 'Just a draft', finished: false })
    expect(document.querySelector('textarea')!.value).toBe('Just a draft')
    type('')
    await click('Speak & send')
    emitSpeech({ id: 2, type: 'ready' })
    await click('Finish & send now')
    act(() => window.dispatchEvent(new Event('blur')))
    expect(api.dictate).toHaveBeenLastCalledWith({ id: 2, action: 'cancel' })
    emitSpeech({ id: 2, type: 'final', text: 'Late', finished: true })
    expect(document.querySelector('textarea')!.value).toBe('')
    expect(api.start).not.toHaveBeenCalled()
    expect(api.transcribe).not.toHaveBeenCalled()
  })

  it('shows speech permission failures, keeps typing available and offers an explicit provider switch', async () => {
    const api = await mount({ speech: { ...speech, ready: true, recipient: 'Configured ASR' } })
    type('First')
    await click('Start dictation')
    emitSpeech({ id: 1, type: 'error', code: 'permission' })
    expect(document.body.textContent).toContain('Allow Speech Recognition')
    expect(document.querySelector('textarea')!.readOnly).toBe(false)
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(api.transcribe).not.toHaveBeenCalled()
    check('Configured ASR')
    await key('keydown', 'Space', button('Hold'))
    await advance(800)
    await key('keyup')
    expect(api.transcribe).toHaveBeenCalledOnce()
    expect(document.querySelector('textarea')!.value).toBe('First audio draft')
    expect(api.config).toHaveBeenCalledOnce()
  })

  it('switches dictation language without changing the panel or the planner', async () => {
    const api = await mount({ speech })
    const language = document.querySelector<HTMLSelectElement>('.options select')!
    act(() => {
      language.value = 'zh'
      language.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click('Start dictation')
    expect(api.dictate).toHaveBeenCalledExactlyOnceWith({ id: 1, action: 'begin', language: 'zh' })
    expect(language.disabled).toBe(true)
    expect(api.select).not.toHaveBeenCalled()
    expect(api.start).not.toHaveBeenCalled()
  })

  it.each(['新任务，屏幕标注：' + '示'.repeat(161), '回看十五秒前的截图'])('never auto-sends an unavailable local command #%#', async text => {
    const api = await prepareCommand()
    await click('Finish & send now')
    emitSpeech({ id: 1, type: 'final', text, finished: true })
    expect(api.start).not.toHaveBeenCalled()
    expect(api.annotate).not.toHaveBeenCalled()
    expect(document.querySelector('textarea')!.value).toBe(text)
    expect(document.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('turns a command interrupted by the time limit into a draft', async () => {
    const api = await prepareCommand()
    await advance(29_000)
    emitSpeech({ id: 1, type: 'partial', text: 'Change' })
    await advance(1000)
    expect(api.dictate).toHaveBeenLastCalledWith({ id: 1, action: 'finish' })
    emitSpeech({ id: 1, type: 'final', text: 'Change the title', finished: true })
    expect(document.querySelector('textarea')!.value).toBe('Change the title')
    expect(api.start).not.toHaveBeenCalled()
  })

  it('keeps normal continuous dictation editable and preserves the chosen operation through the capsule', async () => {
    const api = await mount({ canOperate: true, speech })
    await click('Operate')
    await click('Continuous voice')
    await advance(400)
    emitSpeech({ id: 1, type: 'ready' })
    emitSpeech({ id: 1, type: 'partial', text: 'First' })
    await advance(1100)
    expect(api.dictate).toHaveBeenLastCalledWith({ id: 1, action: 'finish' })
    emitSpeech({ id: 1, type: 'final', text: 'First', finished: true })
    await advance(400)
    emitSpeech({ id: 2, type: 'ready' })
    emitSpeech({ id: 2, type: 'partial', text: 'second' })
    expect(document.querySelector('textarea')!.value).toBe('First second')
    await click('Finish dictation')
    emitSpeech({ id: 2, type: 'final', text: 'second.', finished: true })
    await advance(400)
    expect(document.querySelector('textarea')!.readOnly).toBe(false)
    expect(document.querySelector('textarea')!.value).toBe('First second.')
    await tap('.dive-collapse')
    await tap('.dive-send')
    expect(api.setLayout).toHaveBeenLastCalledWith('expanded')
    expect(button('Operate').getAttribute('aria-pressed')).toBe('true')
    expect(api.start).not.toHaveBeenCalled()
    expect(api.approve).not.toHaveBeenCalled()
  })
})

describe('KunDive Drive', () => {
  const speech = { system: true, ready: false, recipient: '' }
  const request = { ...drive, instruction: 'Rename to Report', revision: 1 }
  const approval: KundiveState = { drive: request, phase: 'approval', step: 1, approvalId: 'first',
    action: { kind: 'setText', label: 'Title', text: 'Report' } }
  async function start() {
    const api = await mount({ canOperate: true, speech })
    await click('Operate')
    await prepare()
    type('')
    check('Redacted controls')
    await click('Start Drive')
    return api
  }

  it('requires explicit per-window consent for Drive frame history and resets on image changes', async () => {
    const api = await mount({ speech, selection: { ...selection, accountId: 'red' } })
    await click('List windows')
    await click('Notebook')
    await click('Check permissions')
    expect(document.body.textContent).not.toContain('Remember window snapshots')
    check('Window snapshot')
    check('Remember window snapshots')
    check('Window snapshot')
    check('Window snapshot')
    const label = [...document.querySelectorAll('label')].find(el => el.textContent?.includes('Remember window snapshots'))!
    expect(label.querySelector('input')!.checked).toBe(false)
    check('Remember window snapshots')
    await click('Start Drive')
    expect(api.startDrive).toHaveBeenCalledWith(expect.objectContaining({ image: true, rememberFrames: true, windowId: 37 }))
  })

  it('requires scope, a blank draft, and no prior reply before sending only the chosen destination', async () => {
    const api = await mount({ speech: { ...speech, ready: true, recipient: 'Alternative ASR' } })
    expect(button('Operate').disabled).toBe(true)
    expect(button('Start Drive').disabled).toBe(true)
    expect(api.startDrive).not.toHaveBeenCalled()
    act(() => emit({ phase: 'done', step: 1, message: 'Old result' }))
    await click('View result')
    await prepare()
    expect(document.querySelector('.drive-choices')).toBeNull()
    type('')
    expect(button('Start Drive').disabled).toBe(true)
    check('Redacted controls')
    check('Include the reply')
    expect(button('Start Drive').disabled).toBe(true)
    check('Include the reply')
    check('Alternative ASR')
    expect(document.querySelector('.drive-choices')).toBeNull()
    check('Alternative ASR')
    const language = document.querySelector<HTMLSelectElement>('.options select')!
    act(() => {
      language.value = 'zh'
      language.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(document.body.textContent).toContain('Only the selected window')
    await click('Start Drive')
    expect(api.startDrive).toHaveBeenCalledExactlyOnceWith({
      mode: 'guide', language: 'zh', windowId: 37, selection, revision: 8, controls: true, image: false
    })
    expect(api.start).not.toHaveBeenCalled()
    expect(api.dictate).not.toHaveBeenCalled()
    expect(api.transcribe).not.toHaveBeenCalled()
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(document.querySelector('.drive-hud footer')?.textContent).toContain('暂停')
    expect(document.querySelector('.drive-hud')?.textContent).toContain('Notebook')
    expect(button('Stop').disabled).toBe(false)
    expect(button('Pause').disabled).toBe(true)
  })

  it('keeps the same mic HUD through corrections, planning, and approval, blocking stale or tentative clicks', async () => {
    const api = await start()
    const hud = document.querySelector('.drive-hud')
    expect(hud).toBeTruthy()
    expect(api.setLayout).toHaveBeenLastCalledWith('drive')
    api.setLayout.mockClear()
    act(() => emit({ phase: 'planning', step: 1, drive: { ...request, speaking: true, tentative: true, partial: 'Rename' } }))
    expect(hud?.querySelector('output')?.textContent).toBe('Rename')
    expect(hud?.querySelector('.drive-mic')?.getAttribute('data-speaking')).toBe('true')
    const step = { ...approval, expiresAt: Date.now() + 30_000 }
    act(() => emit({ ...step, drive: { ...request, tentative: true } }))
    expect(button('Approve once').disabled).toBe(true)
    act(() => emit({ ...step, drive: { ...request, speaking: true, partial: 'Wait' } }))
    expect(hud?.querySelector('output')?.textContent).toBe('Wait')
    await click('Approve once')
    expect(api.approve).not.toHaveBeenCalled()
    act(() => emit({ ...step, approvalId: 'updated', drive: { ...request, instruction: 'Use Outline', revision: 2 },
      action: { kind: 'setText', label: 'Title', text: 'Outline' } }))
    expect(hud?.textContent).not.toContain('Report')
    expect(hud?.textContent).toContain('Use Outline')
    await click('Approve once')
    await click('Approve once')
    expect(api.approve).toHaveBeenCalledExactlyOnceWith('updated')
    act(() => emit({ phase: 'executing', step: 2, drive: request }))
    expect(document.querySelector('.drive-hud')).toBe(hud)
    expect(api.setLayout).not.toHaveBeenCalled()
    expect(button('Pause').disabled).toBe(false)
  })

  it('pauses mid-task, resumes on demand and restores only the last accepted command on double Escape', async () => {
    const api = await start()
    act(() => emit({ phase: 'observing', step: 1, drive: request }))
    await click('Pause')
    expect(api.pauseDrive).toHaveBeenCalledOnce()
    expect(document.querySelector('.drive-mic')?.textContent).toContain('Listening')
    expect(api.resume).not.toHaveBeenCalled()
    act(() => emit({ phase: 'paused', step: 1, code: 'takeover', drive: request }))
    expect(document.querySelector('.drive-hud footer')?.textContent).toContain('Use the button to resume')
    expect(document.querySelector('[role=alert]')).toBeNull()
    await click('Recheck & resume')
    expect(api.resume).toHaveBeenCalledOnce()
    await key('keydown', 'Escape')
    act(() => emit({ phase: 'planning', step: 1, drive: { ...request, partial: 'Wait', instruction: 'Uncommitted', tentative: true } }))
    await key('keydown', 'Escape')
    expect(api.stop).toHaveBeenCalledOnce()
    expect(document.querySelector('textarea')!.value).toBe(request.instruction)
    expect(button('Share & start').disabled).toBe(true)
    expect(api.approve).not.toHaveBeenCalled()
  })

  it('suppresses reply audio during Drive and surfaces permission or timeout errors without sharing again', async () => {
    const api = await mount({ speech })
    check('Read replies')
    await prepare()
    type('')
    check('Redacted controls')
    await click('Start Drive')
    act(() => emit({ phase: 'guiding', step: 1, message: 'Try here', drive: request }))
    expect(document.querySelector('.drive-hud')?.textContent).toContain('Try here')
    act(() => emit({ phase: 'listening', step: 1, message: 'Try here', drive: request }))
    expect(synth.speak).not.toHaveBeenCalled()
    act(() => emit({ phase: 'error', step: 1, code: 'speech-timeout' }))
    expect(document.querySelector('[role=alert]')?.textContent).toContain('Drive stopped')
    expect(document.querySelector('textarea')!.value).toBe(request.instruction)
    act(() => emit({ phase: 'error', step: 0, code: 'permission' }))
    expect(document.querySelector('[role=alert]')?.textContent).toContain('Allow Speech Recognition')
    expect(api.startDrive).toHaveBeenCalledOnce()
    expect(api.start).not.toHaveBeenCalled()
  })
})

describe('Windows system voice', () => {
  const speech: KundiveConfig['speech'] = { system: true, languages: ['zh'], ready: true, recipient: 'Configured ASR' }
  const selectValue = (select: HTMLSelectElement, value: string) => act(() => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })

  it.each([['build', 'This Windows build'], ['policy', 'approval policy']] as const)(
    'explains the Windows %s restriction even with access granted', async (operationBlock, reason) => {
      const api = await mount({ platform: 'win32', operationBlock })
      await click('Check access')
      expect(button('Operate').disabled).toBe(true)
      expect(document.body.textContent).toContain(reason)
      expect(api.start).not.toHaveBeenCalled()
    })

  it('makes desktop sharing opt-in and requires a named target for every Windows approval', async () => {
    const api = await mount({ platform: 'win32', canOperate: true })
    expect(button('Single window').getAttribute('aria-pressed')).toBe('true')
    await click('Operate')
    await click('Check access')
    check('Redacted controls')
    await click('Full desktop')
    type('把标题改成周报')
    expect(button('Share & start').disabled).toBe(true)
    expect(document.body.textContent).toContain('App names and window titles')
    check('Redacted controls')
    await click('Share & start')
    expect(api.windows).not.toHaveBeenCalled()
    expect(api.start).toHaveBeenCalledExactlyOnceWith({ mode: 'operate', instruction: '把标题改成周报', desktop: true,
      windowId: 0, controls: true, image: false, selection, revision: 8 })
    const pending: KundiveState = { phase: 'approval', step: 1, action: { kind: 'setText', label: '标题', text: '周报' },
      approvalId: 'first', expiresAt: Date.now() + 20000 }
    act(() => emit(pending))
    expect(button('Approve once').disabled).toBe(true)
    act(() => emit({ ...pending, desktopTarget: { app: 'Notepad', title: '草稿' } }))
    expect(document.body.textContent).toContain('Notepad · 草稿')
    await click('Approve once')
    expect(api.approve).toHaveBeenCalledExactlyOnceWith('first')
    act(() => emit({ ...pending, approvalId: 'second', step: 2, desktopTarget: { app: 'Edge', title: '计划' } }))
    expect(document.body.textContent).not.toContain('草稿')
    expect(document.body.textContent).toContain('Edge · 计划')
    await click('Cancel')
    expect(button('Single window').getAttribute('aria-pressed')).toBe('true')
  })

  it('starts Windows desktop Drive without an old window or a one-shot voice shortcut', async () => {
    const api = await mount({ platform: 'win32', speech: { ...speech, languages: ['en'] } })
    await click('Full desktop')
    await click('Check access')
    check('Redacted controls')
    expect(document.querySelectorAll('.drive-choices button')).toHaveLength(1)
    await click('Start Drive')
    expect(api.startDrive).toHaveBeenCalledExactlyOnceWith({ mode: 'guide', language: 'en', desktop: true,
      windowId: 0, controls: true, image: false, selection, revision: 8 })
    act(() => emit({ phase: 'observing', step: 1, drive, desktopTarget: { app: 'Notepad', title: '草稿' } }))
    expect(document.querySelector('.drive-target')?.textContent).toContain('Notepad · 草稿')
    expect(api.windows).not.toHaveBeenCalled()
  })

  it('waits for an installed speech language and starts Drive in that language on the selected window', async () => {
    const api = await mount({ platform: 'win32', speech }, true)
    await act(async () => document.querySelector<HTMLButtonElement>('.dive-record')!.click())
    expect(api.dictate).not.toHaveBeenCalled()
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Windows Speech')
    expect(document.body.textContent).not.toMatch(/macOS|Apple|⌃⇧/)
    const language = document.querySelector<HTMLSelectElement>('[aria-label="Choose a speech language"]')!
    expect(language.value).toBe('')
    expect([...language.options].map(option => option.value)).toEqual(['', 'zh'])
    expect(button('Start dictation').disabled).toBe(true)
    selectValue(language, 'zh')
    const shortcut = document.querySelector<HTMLSelectElement>('.options select')!
    selectValue(shortcut, 'KeyM')
    expect(button('Start dictation').textContent).toContain('Ctrl+Shift+M')
    await key('keydown', 'KeyM')
    expect(api.dictate).toHaveBeenCalledExactlyOnceWith({ action: 'begin', id: 1, language: 'zh' })
    act(() => dictate({ id: 1, type: 'ready' }))
    act(() => dictate({ id: 1, type: 'partial', text: '查找标题' }))
    expect(document.querySelector('textarea')?.value).toBe('查找标题')
    await key('keyup', 'KeyM')
    act(() => dictate({ id: 1, type: 'final', text: '查找标题栏', finished: true }))
    expect(document.querySelector('textarea')?.value).toBe('查找标题栏')
    type('')
    await click('List windows')
    await click('Notebook')
    await click('Check access')
    expect(button('Start Drive').disabled).toBe(true)
    check('Redacted controls')
    await click('Start Drive')
    expect(api.startDrive).toHaveBeenCalledExactlyOnceWith({
      mode: 'guide', language: 'zh', windowId: 37, selection, revision: 8, controls: true, image: false
    })
    expect(document.querySelector('.drive-hud footer')?.textContent).toContain('暂停')
    expect(api.transcribe).not.toHaveBeenCalled()
    expect(api.approve).not.toHaveBeenCalled()
  })

  it('keeps typing and manual provider selection when no system language is installed', async () => {
    const api = await mount({ platform: 'win32', speech: { ...speech, system: false, languages: [] } }, true)
    await act(async () => document.querySelector<HTMLButtonElement>('.dive-record')!.click())
    expect(document.body.textContent).toContain('Install a supported speech language')
    expect(document.querySelector('.drive-choices')).toBeNull()
    expect(button('Start dictation').disabled).toBe(true)
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(api.dictate).not.toHaveBeenCalled()
    type('First')
    expect(document.querySelector('textarea')!.readOnly).toBe(false)
    check('Configured ASR')
    await key('keydown', 'Space', button('Hold'))
    await advance(750)
    await key('keyup')
    expect(api.transcribe).toHaveBeenCalledOnce()
    expect(document.querySelector('textarea')!.value).toBe('First audio draft')
    check('Configured ASR')
    expect(button('Start dictation').disabled).toBe(true)
    expect(getUserMedia).toHaveBeenCalledOnce()
  })

  it('reports Windows capability failures without showing macOS permission requests', async () => {
    const api = await mount({ platform: 'win32', canOperate: true, speech: { ...speech, languages: ['en'] } })
    api.permissions.mockResolvedValue({ accessibility: true, screen: false, input: false })
    await click('Operate')
    await click('List windows')
    await click('Notebook')
    await click('Check access')
    expect(document.querySelector('.scope')?.textContent).toContain('UI Automation')
    expect(document.querySelector('.scope')?.textContent).toContain('Takeover detection')
    expect(document.querySelector('.scope')?.textContent).toContain('Unavailable')
    expect(document.querySelector('.scope .request')).toBeNull()
    check('Redacted controls')
    expect(button('Start Drive').disabled).toBe(true)
    expect(api.permissions).toHaveBeenCalledExactlyOnceWith()
    await click('Start dictation')
    act(() => dictate({ id: 1, type: 'error', code: 'microphone' }))
    expect(document.querySelector('[role=alert]')?.textContent).toContain('allow desktop apps')
    expect(document.body.textContent).not.toMatch(/macOS|Apple|System Settings|Screen recording/)
    expect(api.startDrive).not.toHaveBeenCalled()
    expect(api.transcribe).not.toHaveBeenCalled()
  })
})
