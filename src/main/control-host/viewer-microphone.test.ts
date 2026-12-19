import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { bindViewerMicrophone } from './viewer-microphone'
import { viewerMicrophoneChannel } from '../../shared/viewer-microphone'

afterEach(() => { vi.useRealTimers() })

it('grants one audio request in the controlling, focused viewer and rejects foreign frames', () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  const url = 'file:///signed/viewer/index.html'
  const mainFrame = { url }
  const handle = vi.fn()
  const contents = Object.assign(new EventEmitter(), {
    ipc: { handle }, mainFrame, isDestroyed: () => false, getURL: () => url
  })
  const window = Object.assign(new EventEmitter(), {
    webContents: contents, isDestroyed: () => false, isFocused: () => true,
    isVisible: () => true, isMinimized: () => false
  })
  let controlling = false
  const grant = bindViewerMicrophone(window as any, url, () => controlling)
  expect(handle).toHaveBeenCalledWith(viewerMicrophoneChannel, expect.any(Function))
  const open = (senderFrame = mainFrame) => handle.mock.calls[0][1]({ sender: contents, senderFrame }, 'open')
  const details = { isMainFrame: true, requestingUrl: url }
  const request = (mediaTypes = ['audio']) => grant.request(contents as any, { ...details, mediaTypes } as any)
  expect(open()).toBe(false)
  controlling = true
  expect(open({ url })).toBe(false)
  expect(request()).toBe(false)
  expect(open()).toBe(true)
  expect(grant.check(contents as any, { ...details, mediaType: 'audio' })).toBe(true)
  expect(grant.check(null, { ...details, mediaType: 'audio' })).toBe(false)
  expect(grant.check(contents as any, { ...details, mediaType: 'video' })).toBe(false)
  expect(grant.check(contents as any, { ...details, isMainFrame: false, mediaType: 'audio' })).toBe(false)
  expect(request(['audio', 'video'])).toBe(false)
  expect(request([])).toBe(false)
  expect(request()).toBe(true)
  expect(request()).toBe(false)
  for (const event of ['blur', 'hide', 'minimize']) {
    expect(open()).toBe(true)
    window.emit(event)
    expect(request()).toBe(false)
  }
  expect(open()).toBe(true)
  vi.advanceTimersByTime(1501)
  expect(request()).toBe(false)
  expect(open()).toBe(true)
  controlling = false
  expect(request()).toBe(false)
  grant.revoke()
})
