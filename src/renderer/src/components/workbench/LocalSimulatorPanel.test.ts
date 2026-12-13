import { createElement, type ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalSimulatorApi, LocalSimulatorFrame } from '../../../../shared/local-simulator'
import i18n from '../../i18n'
import en from '../../locales/en/common/commands-sdd.json'
import hi from '../../locales/hi/common/commands-sdd.json'
import ja from '../../locales/ja/common/commands-sdd.json'
import ko from '../../locales/ko/common/commands-sdd.json'
import ru from '../../locales/ru/common/commands-sdd.json'
import th from '../../locales/th/common/commands-sdd.json'
import zh from '../../locales/zh/common/commands-sdd.json'
import { LocalSimulatorPanel } from './LocalSimulatorPanel'

const firstId = 'a37590b9-cd44-4c7b-a706-9852ef957ad4'
const secondId = 'ced5244e-d357-44ca-94bc-3f50b9aac322'
const jpeg: LocalSimulatorFrame = { image: 'data:image/jpeg;base64,/9j/AA==', width: 100, height: 200, capturedAt: 1 }
const device = { id: 'test-device', name: 'Test device', runtime: 'Test OS', booted: true }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

function mockApi() {
  return {
    list: vi.fn<LocalSimulatorApi['list']>().mockResolvedValue({ devices: [device] }),
    start: vi.fn<LocalSimulatorApi['start']>().mockResolvedValue(undefined),
    frame: vi.fn<LocalSimulatorApi['frame']>().mockResolvedValue(jpeg),
    input: vi.fn<LocalSimulatorApi['input']>().mockResolvedValue(undefined),
    stop: vi.fn<LocalSimulatorApi['stop']>().mockResolvedValue(undefined)
  }
}

describe('LocalSimulatorPanel', () => {
  let renderer: ReactTestRenderer | undefined
  let api: ReturnType<typeof mockApi>
  let doc: EventTarget & { hidden: boolean }
  let randomUUID: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    api = mockApi()
    doc = Object.assign(new EventTarget(), { hidden: false })
    randomUUID = vi.fn().mockReturnValueOnce(firstId).mockReturnValueOnce(secondId)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('window', { kunGui: { platform: 'darwin', localSimulator: api } })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('crypto', { randomUUID })
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = undefined
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function render(props: Partial<ComponentProps<typeof LocalSimulatorPanel>> = {}) {
    await act(async () => {
      const element = createElement(LocalSimulatorPanel, { active: true, ...props })
      if (renderer) renderer.update(element)
      else renderer = create(element)
    })
  }

  function button(label: string) {
    const found = renderer!.root.findAllByType('button').find(node => node.props['aria-label'] === label || node.children.includes(label))
    if (!found) throw new Error(`Button not found: ${label}`)
    return found
  }
  async function click(label: string) {
    const node = button(label)
    expect(node.props.disabled).not.toBe(true)
    await act(async () => { node.props.onClick() })
  }
  function frames() { return renderer!.root.findAllByType('img') }

  it('shows a desktop-only notice when the preload API is absent', async () => {
    vi.stubGlobal('window', {})
    await render()
    expect(renderer!.root.findByType('p').children.join('')).toMatch(/only in Kun Desktop/)
    expect(renderer!.root.findAllByType('button')).toHaveLength(0)
  })

  it('lists iOS on Mac without starting and disconnects the explicitly connected stream', async () => {
    await render()
    expect(api.list).toHaveBeenCalledExactlyOnceWith('ios')
    expect(api.start).not.toHaveBeenCalled()
    expect(button(device.name).props['aria-pressed']).toBe(true)
    expect(button('Connect').children).toContain('Connect to Test device')
    await click('Connect')
    expect(randomUUID).toHaveBeenCalledOnce()
    expect(api.start).toHaveBeenCalledExactlyOnceWith({ viewId: firstId, platform: 'ios', deviceId: device.id })
    expect(api.frame).toHaveBeenCalledExactlyOnceWith(firstId)
    expect(frames()[0].props.src).toBe(jpeg.image)
    expect(button('Attach screenshot to draft').props.disabled).toBe(true)
    await click('Disconnect')
    expect(api.stop).toHaveBeenCalledExactlyOnceWith(firstId)
    expect(frames()).toHaveLength(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(api.frame).toHaveBeenCalledOnce()
    expect(api.start).toHaveBeenCalledOnce()
  })

  it('immediately cancels a pending boot and does not let its late completion overwrite a new connection', async () => {
    api.list.mockResolvedValue({ devices: [{ ...device, booted: false }] })
    const boot = deferred<void>()
    api.start.mockReturnValueOnce(boot.promise)
    await render()
    await click('Start and connect')
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(renderer!.root.findByProps({ children: 'Waited 00:02' })).toBeTruthy()
    await click('Cancel connection')
    expect(api.stop).toHaveBeenCalledExactlyOnceWith(firstId)
    expect(api.frame).not.toHaveBeenCalled()
    await click('Start and connect')
    expect(api.frame).toHaveBeenCalledExactlyOnceWith(secondId)
    await act(async () => { boot.resolve(undefined) })
    expect(api.frame).toHaveBeenCalledOnce()
    expect(frames()).toHaveLength(1)
  })

  it.each(['inactive', 'hidden', 'unmount', 'platform switch'] as const)('stops and discards a pending frame on %s', async reason => {
    const pending = deferred<LocalSimulatorFrame>()
    api.frame.mockReturnValueOnce(pending.promise)
    await render()
    await click('Connect')
    if (reason === 'inactive') await render({ active: false })
    if (reason === 'hidden') await act(async () => {
      doc.hidden = true
      doc.dispatchEvent(new Event('visibilitychange'))
    })
    if (reason === 'unmount') {
      act(() => renderer!.unmount())
      renderer = undefined
    }
    if (reason === 'platform switch') {
      await click('Switch device')
      await click('Android')
      expect(api.list).toHaveBeenLastCalledWith('android')
    }
    expect(api.stop).toHaveBeenCalledExactlyOnceWith(firstId)
    await act(async () => { pending.resolve(jpeg); await vi.advanceTimersByTimeAsync(1000) })
    if (renderer) expect(frames()).toHaveLength(0)
    expect(api.start).toHaveBeenCalledOnce()
    expect(api.frame).toHaveBeenCalledOnce()
  })

  it.each([{ host: 'darwin', delay: 125 }, { host: 'linux', delay: 125 }])(
    'rate-limits ready frames on $host to one per $delay ms', async ({ host, delay }) => {
      vi.stubGlobal('window', { kunGui: { platform: host, localSimulator: api } })
      await render()
      await click('Connect')
      await act(async () => { await vi.advanceTimersByTimeAsync(delay - 1) })
      expect(api.frame).toHaveBeenCalledOnce()
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(api.frame).toHaveBeenCalledTimes(2)
    }
  )

  it('polls Android serially with backpressure and times out a stalled frame', async () => {
    vi.stubGlobal('window', { kunGui: { platform: 'linux', localSimulator: api } })
    const pending = deferred<LocalSimulatorFrame>()
    api.frame.mockReturnValueOnce(pending.promise).mockReturnValueOnce(new Promise(() => {}))
    await render()
    expect(api.list).toHaveBeenCalledExactlyOnceWith('android')
    await click('Connect')
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(api.frame).toHaveBeenCalledOnce()
    await act(async () => { pending.resolve(jpeg); await vi.advanceTimersByTimeAsync(10) })
    expect(api.frame).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(api.stop).toHaveBeenCalledExactlyOnceWith(firstId)
    expect(frames()).toHaveLength(0)
    expect(renderer!.root.findByProps({ role: 'alert' }).children).toEqual(['The simulator connection was interrupted.'])
    expect(button('Retry connection').props.disabled).toBe(false)
    expect(api.start).toHaveBeenCalledOnce()
  })

  it('distinguishes a busy device without showing the IPC error message', async () => {
    api.start.mockRejectedValueOnce(new Error('Error invoking method: SIMULATOR_BUSY /private/device-path'))
    await render()
    await click('Connect')
    expect(renderer!.root.findByProps({ role: 'alert' }).children).toEqual([
      'The simulator is in use by another session. Disconnect it there or select another device.'
    ])
    expect(api.stop).toHaveBeenCalledExactlyOnceWith(firstId)
  })

  it('shows setup guidance until an explicit refresh discovers a device', async () => {
    api.list.mockResolvedValueOnce({ devices: [], issue: 'xcode' })
    await render()
    expect(button('Start and connect').props.disabled).toBe(true)
    expect(renderer!.root.findByProps({ role: 'status' }).children.join('')).toMatch(/open Xcode/)
    await click('Refresh devices')
    expect(api.list.mock.calls).toEqual([['ios'], ['ios']])
    expect(button('Connect').props.disabled).toBe(false)
    expect(api.start).not.toHaveBeenCalled()
  })

  it('rejects Android text outside the allowed set and accepts exactly 200 allowed characters', async () => {
    vi.stubGlobal('window', { kunGui: { platform: 'linux', localSimulator: api } })
    await render()
    await click('Connect')
    expect(renderer!.root.findAllByType('input')).toHaveLength(0)
    await click('Enter text')
    const submit = async (value: string) => {
      await act(async () => { renderer!.root.findByType('input').props.onChange({ target: { value } }) })
      const disabled = button('Type on device').props.disabled
      await act(async () => { await renderer!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }) })
      return disabled
    }
    for (const invalid of ['', 'ä', '$', 'a\n', 'a'.repeat(201)]) expect(await submit(invalid)).toBe(true)
    expect(api.input).not.toHaveBeenCalled()
    const text = 'Ab9 ._@+,:/-'.padEnd(200, 'a')
    expect(await submit(text)).toBe(false)
    expect(api.input).toHaveBeenCalledExactlyOnceWith({ viewId: firstId, sequence: 1, input: { kind: 'text', text } })
  })

  it('normalizes image coordinates inside a letterbox and captures and clamps an outside swipe', async () => {
    await render()
    await click('Connect')
    expect(button('Hide phone frame').props['aria-pressed']).toBe(true)
    await click('Hide phone frame')
    expect(button('Show phone frame').props['aria-pressed']).toBe(false)
    expect(api.start).toHaveBeenCalledOnce()
    const surface = frames()[0].parent!
    const node = {
      isConnected: true, getBoundingClientRect: () => ({ left: 10, top: 20, width: 300, height: 200 }),
      setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn()
    }
    const pointer = (clientX: number, clientY: number, timeStamp: number) => ({
      currentTarget: node, pointerId: 1, isPrimary: true, button: 0, clientX, clientY, timeStamp
    })
    await act(async () => { surface.props.onPointerDown(pointer(109, 70, 0)); surface.props.onPointerUp(pointer(109, 70, 5)) })
    expect(node.setPointerCapture).not.toHaveBeenCalled()
    expect(api.input).not.toHaveBeenCalled()
    await act(async () => { surface.props.onPointerDown(pointer(135, 70, 10)); surface.props.onPointerUp(pointer(135, 70, 15)) })
    await act(async () => { surface.props.onPointerDown(pointer(135, 70, 20)); surface.props.onPointerUp(pointer(240, 170, 35)) })
    expect(node.setPointerCapture).toHaveBeenCalledWith(1)
    expect(node.releasePointerCapture).toHaveBeenCalledTimes(2)
    expect(api.input).toHaveBeenNthCalledWith(1, { viewId: firstId, sequence: 1, input: { kind: 'tap', x: 0.25, y: 0.25 } })
    expect(api.input).toHaveBeenNthCalledWith(2, {
      viewId: firstId, sequence: 2, input: { kind: 'swipe', x: 0.25, y: 0.25, endX: 1, endY: 0.75, durationMs: 100 }
    })
  })

  it('allows one input in flight and never replays an intervening action', async () => {
    const pending = deferred<void>()
    api.input.mockReturnValueOnce(pending.promise)
    await render()
    await click('Connect')
    const lock = button('Lock')
    await act(async () => { button('Home').props.onClick(); lock.props.onClick() })
    expect(button('Lock').props.disabled).toBe(true)
    expect(api.input).toHaveBeenCalledExactlyOnceWith({ viewId: firstId, sequence: 1, input: { kind: 'button', button: 'home' } })
    await act(async () => { pending.resolve(undefined) })
    expect(api.input).toHaveBeenCalledOnce()
    await click('Lock')
    expect(api.input).toHaveBeenNthCalledWith(2, { viewId: firstId, sequence: 2, input: { kind: 'button', button: 'lock' } })
  })

  it('attaches only after an explicit click and hands off the JPEG body without the data URL prefix', async () => {
    const onAttachImage = vi.fn().mockResolvedValue('attachment-id')
    await render({ onAttachImage })
    await click('Connect')
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(onAttachImage).not.toHaveBeenCalled()
    await click('Attach screenshot to draft')
    expect(onAttachImage).toHaveBeenCalledExactlyOnceWith({
      dataBase64: '/9j/AA==', mimeType: 'image/jpeg', name: 'simulator-screenshot.jpg'
    })
    await click('Disconnect')
    expect(onAttachImage).toHaveBeenCalledOnce()
  })
})

function translationKeys(object: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(object).flatMap(([key, value]) => typeof value === 'string'
    ? [prefix + key] : translationKeys(value as Record<string, unknown>, `${prefix}${key}.`))
}

it.each(Object.entries({ hi, ja, ko, ru, th, zh }))('keeps simulator translation keys in English resource order for %s', (_language, locale) => {
  expect(locale.rightPanelSimulator).not.toBe(en.rightPanelSimulator)
  expect(translationKeys(locale.localSimulator)).toEqual(translationKeys(en.localSimulator))
})
