/** @vitest-environment jsdom */
import { act, createElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TerminalCreatePayload, TerminalCreateResult, TerminalDataPayload, TerminalExitPayload } from '@shared/terminal'
import { CanvasTerminal } from './CanvasTerminal'

// Exercise the real xterm parser, mouse selection, key handler and FitAddon.
// jsdom lacks layout, canvas metrics and media queries.
vi.hoisted(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }))
vi.mock('../terminal/terminal-settings', async () => ({
  currentTerminalSettings: (await import('@shared/app-settings-terminal')).defaultTerminalSettings
}))

function channel<T>() {
  const listeners = new Set<(event: T) => void>()
  return {
    subscribe(fn: (event: T) => void) { listeners.add(fn); return () => listeners.delete(fn) },
    emit(event: T) { listeners.forEach(fn => fn(event)) },
    listeners
  }
}

const data = channel<TerminalDataPayload>()
const exit = channel<TerminalExitPayload>()
const api = {
  createTerminal: vi.fn(async ({ sessionId }: TerminalCreatePayload): Promise<TerminalCreateResult> => ({ ok: true, sessionId })),
  disposeTerminal: vi.fn(async (_id: string) => true),
  writeToTerminal: vi.fn(async () => true),
  resizeTerminal: vi.fn(async () => true),
  onTerminalData: data.subscribe,
  onTerminalExit: exit.subscribe
}
let container: HTMLDivElement
let root: Root
const props = { id: 'one', root: '/project', active: true, onTitle: vi.fn() }
const observers = new Set<() => void>()

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', api)
  vi.stubGlobal('matchMedia', () => ({ addListener() {}, removeListener() {} }))
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return { measureText: () => ({ width: 8, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }) } }
  })
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe() { observers.add(this.callback) }
    disconnect() { observers.delete(this.callback) }
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(data.listeners.size + exit.listeners.size + observers.size).toBe(0)
})

it('isolates live cards, keeps hidden output and never grabs focus', async () => {
  const nextTitle = vi.fn()
  const render = (active: boolean) => act(async () => root.render(createElement(StrictMode, null,
    createElement(CanvasTerminal, { ...props, active, onTitle: active ? props.onTitle : nextTitle }),
    createElement(CanvasTerminal, { ...props, id: 'two' })
  )))
  await render(true)
  expect(api.createTerminal).toHaveBeenCalledTimes(2)
  const [a, b] = api.createTerminal.mock.calls.map(([payload]) => payload)
  expect(a.cwd).toBe(props.root)
  expect(a.sessionId).not.toBe(b.sessionId)
  expect(api.writeToTerminal).not.toHaveBeenCalled()
  const [first, second] = container.querySelectorAll('textarea')
  first.focus()
  first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }))
  expect(api.writeToTerminal).toHaveBeenCalledWith({ sessionId: a.sessionId, data: '\r' })
  await render(false)
  expect(document.activeElement).not.toBe(first)
  second.focus()
  data.emit({ sessionId: a.sessionId, data: '\x1b]0;hidden title\x07' })
  await vi.waitFor(() => expect(nextTitle).toHaveBeenCalledWith('hidden title'))
  expect(props.onTitle).not.toHaveBeenCalled()
  await render(true)
  expect(document.activeElement).toBe(second)
  expect(container.querySelector('textarea')).toBe(first)
  expect(api.createTerminal).toHaveBeenCalledTimes(2)
  expect(api.disposeTerminal).not.toHaveBeenCalled()
  await act(async () => root.render(null))
  expect(api.disposeTerminal.mock.calls.flat().sort()).toEqual([a.sessionId, b.sessionId].sort())
})

it('waits for activation, retries failure and exit, and ignores stale events', async () => {
  await act(async () => root.render(createElement(CanvasTerminal, { ...props, active: false })))
  expect(api.createTerminal).not.toHaveBeenCalled()
  api.createTerminal.mockResolvedValueOnce({ ok: false, message: 'No shell' })
  await act(async () => root.render(createElement(CanvasTerminal, props)))
  expect(container.textContent).toContain('No shell')
  const retry = () => act(async () => container.querySelector('button')!.click())
  await retry()
  const { sessionId } = api.createTerminal.mock.calls[1][0]
  await act(async () => exit.emit({ sessionId, exitCode: 2 }))
  expect(container.textContent).toContain('Terminal exited (2)')
  await retry()
  expect(api.createTerminal.mock.calls[2][0].sessionId).not.toBe(sessionId)
  await act(async () => exit.emit({ sessionId, exitCode: 1 }))
  expect(container.querySelector('button')).toBeNull()
  expect(container.querySelectorAll('.xterm')).toHaveLength(1)
})

it('fits layout pixels and copies the intended cells under a translated, scaled parent', async () => {
  const clipboard = { readText: vi.fn(async () => 'paste'), writeText: vi.fn(async (_value: string) => {}) }
  vi.stubGlobal('navigator', { platform: 'Linux', clipboard })
  await act(async () => root.render(createElement(CanvasTerminal, props)))
  const { sessionId } = api.createTerminal.mock.calls[0][0]
  const host = container.querySelector<HTMLElement>('.canvas-terminal-host')!
  const screen = container.querySelector<HTMLElement>('.xterm-screen')!
  host.style.cssText = 'width: 814px; height: 460px'
  host.querySelector<HTMLElement>('.xterm')!.style.padding = '0px'
  screen.style.padding = '0px'
  for (const node of [host, screen]) {
    node.getBoundingClientRect = () => new DOMRect(90, 60, parseFloat(node.style.width) / 2, parseFloat(node.style.height) / 2)
  }
  observers.forEach(notify => notify())
  await vi.waitFor(() => expect(api.resizeTerminal).toHaveBeenCalledWith({ sessionId, cols: 100, rows: 20 }))
  data.emit({ sessionId, data: 'abcdefghij\x1b]0;ready\x07' })
  await vi.waitFor(() => expect(props.onTitle).toHaveBeenCalledWith('ready'))
  const drag = (type: string, col: number) => screen.dispatchEvent(new MouseEvent(type, {
    bubbles: true, detail: 1, button: 0, clientX: 90 + col * 4, clientY: 65
  }))
  drag('mousedown', 2)
  drag('mousemove', 7)
  drag('mouseup', 7)
  const shortcut = (key: string) => host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', {
    key, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true
  }))
  shortcut('c')
  expect(clipboard.writeText).toHaveBeenCalledWith('cdefg')
  shortcut('v')
  await vi.waitFor(() => expect(api.writeToTerminal).toHaveBeenCalledWith({ sessionId, data: 'paste' }))

  await act(async () => root.render(createElement(CanvasTerminal, { ...props, active: false })))
  host.style.width = '654px'
  observers.forEach(notify => notify())
  shortcut('v')
  await new Promise(resolve => requestAnimationFrame(resolve))
  expect(api.writeToTerminal).toHaveBeenCalledTimes(1)
  expect(api.resizeTerminal).toHaveBeenCalledTimes(1)
  await act(async () => root.render(createElement(CanvasTerminal, props)))
  await vi.waitFor(() => expect(api.resizeTerminal).toHaveBeenLastCalledWith({ sessionId, cols: 80, rows: 20 }))
})

it('cancels an in-flight launch when removed', async () => {
  let finish!: (result: TerminalCreateResult) => void
  api.createTerminal.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await act(async () => root.render(createElement(CanvasTerminal, props)))
  const { sessionId } = api.createTerminal.mock.calls[0][0]
  await act(async () => root.render(null))
  expect(api.disposeTerminal).toHaveBeenCalledWith(sessionId)
  await act(async () => finish({ ok: true, sessionId, shell: '/bin/zsh' }))
  expect(props.onTitle).not.toHaveBeenCalled()
})

it('releases a hidden PTY once on document unload, not a temporary page suspension', async () => {
  await act(async () => root.render(createElement(CanvasTerminal, props)))
  const { sessionId } = api.createTerminal.mock.calls[0][0]
  await act(async () => root.render(createElement(CanvasTerminal, { ...props, active: false })))
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
  expect(api.disposeTerminal).not.toHaveBeenCalled()
  window.dispatchEvent(new PageTransitionEvent('pagehide'))
  expect(api.disposeTerminal).toHaveBeenCalledWith(sessionId)
  expect(data.listeners.size + exit.listeners.size + observers.size).toBe(0)
  await act(async () => root.render(null))
  expect(api.disposeTerminal).toHaveBeenCalledTimes(1)
})
