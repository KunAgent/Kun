import { afterEach, expect, it, vi } from 'vitest'
import { createLivePeer, PlaybackGate } from './kundive-live'

function playback() {
  const status = vi.fn()
  const mute = vi.fn()
  const redirect = vi.fn()
  const gate = new PlaybackGate(status, mute, redirect)
  gate.started()
  return { gate, status, mute, redirect }
}

it('measures one first audible response per speech boundary, excluding muted or interrupted audio', () => {
  const { gate, status } = playback()
  function speak(at: number) {
    for (const offset of [0, 25, 50]) gate.sample(at + offset, 0.2, 0)
    gate.sample(at + 300, 0, 0)
  }
  gate.sample(0, 0, 0.2) // greeting, not a response
  speak(500)
  gate.sample(930, 0, 0.2)
  gate.sample(960, 0, 0.2)
  expect(status.mock.calls.at(-1)?.[0].latency).toEqual({ samples: 1, lastMs: 130, meanMs: 130 })
  speak(1500)
  gate.interrupt(1810)
  gate.sample(1900, 0, 0.2)
  gate.sample(2400, 0, 0)
  speak(2600)
  gate.sample(3210, 0, 0.2)
  expect(status.mock.calls.at(-1)?.[0].latency).toEqual({ samples: 2, lastMs: 310, meanMs: 220 })
})

it('offers only bounded assistant captions, never the user or muted output, to a local matcher', () => {
  const mention = vi.fn()
  const gate = new PlaybackGate(vi.fn(), vi.fn(), vi.fn(), mention)
  gate.started()
  gate.caption(true, 'private user text', 0, 10)
  gate.caption(false, 'a'.repeat(400), 10, 20)
  gate.interrupt(100)
  gate.caption(false, 'drained', 20, 100)
  gate.sample(600, 0, 0)
  gate.caption(false, 'stale', 80, 90)
  gate.caption(false, 'fresh', 110, 120)
  expect(mention.mock.calls).toEqual([['a'.repeat(320)], ['fresh']])
})

it('ignores a single click, then interrupts sustained overlapping speech once and keeps draining both tracks', () => {
  const { gate, status, mute, redirect } = playback()
  gate.caption(false, 'old reply', 0, 15)
  gate.sample(25, 0.2, 0.15)
  gate.sample(50, 0, 0.15)
  gate.sample(75, 0.2, 0.15)
  gate.sample(100, 0.2, 0.15)
  expect(mute).not.toHaveBeenCalled()
  gate.sample(125, 0.2, 0.15)
  expect(mute).toHaveBeenCalledExactlyOnceWith(true)
  gate.caption(true, 'correction', 125, 200)
  gate.caption(false, 'still draining', 120, 250)
  gate.sample(625, 0, 0.1)
  gate.interrupt(650)
  expect(redirect).toHaveBeenCalledOnce()
  expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ input: 'correction', output: '', interrupted: true }))
  gate.sample(860, 0, 0)
  expect(mute.mock.calls).toEqual([[true], [false]])
  gate.caption(false, 'late', 210, 245)
  gate.caption(false, 'new', 900, 920)
  expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ output: 'new', interrupted: false }))
})

it('does not mistake a fast first reply during mic hangover for overlapping speech', () => {
  const { gate, status, mute, redirect } = playback()
  for (let now = 0; now <= 800; now += 25) {
    gate.sample(now, now <= 400 ? .2 : 0, now >= 525 ? .2 : 0)
    if (now === 400) gate.caption(true, 'question', 0, 400)
    if (now === 550) gate.caption(false, 'first reply', 525, 550)
  }
  expect(redirect).not.toHaveBeenCalled()
  expect(mute).not.toHaveBeenCalled()
  expect(status.mock.calls.at(-1)?.[0]).toMatchObject({ output: 'first reply', latency: { samples: 1, lastMs: 125 } })
})

it.each([125, 375, 650])('recovers a reply %i ms after barge-in without losing its first audible sample or caption', lag => {
  const { gate, status, mute, redirect } = playback()
  const start = 400 + lag
  const heard: boolean[] = []
  for (let now = 0; now <= start + 1000; now += 25) {
    gate.sample(now, now >= 100 && now <= 400 ? .2 : 0, now <= 450 || now >= start ? .2 : 0)
    if (now === 25) gate.caption(false, 'old', 0, 25)
    if (now === 400) gate.caption(true, 'correction', 100, 400)
    if (now === 425) gate.caption(false, 'late', 80, 390)
    if (now === start + 100) gate.caption(false, 'new', start, start + 100)
    if (now >= start) heard.push(mute.mock.calls.at(-1)?.[0] === false)
  }
  expect(heard.filter(Boolean)).toHaveLength(41)
  expect(redirect).toHaveBeenCalledOnce()
  expect(status.mock.calls.at(-1)?.[0]).toMatchObject({ output: 'new', interrupted: false, latency: { samples: 1 } })
})

it('uses a new transcript after the correction to recover even if output never falls silent', () => {
  const { gate, status, mute } = playback()
  for (let now = 0; now <= 750; now += 25) {
    gate.sample(now, now < 300 ? .2 : 0, .2)
    if (now === 250) gate.caption(true, 'new question', 0, 300)
    if (now === 475) gate.caption(false, 'old', 50, 250)
    if (now === 500) {
      expect(mute.mock.calls).toEqual([[true]])
      gate.caption(false, 'answer', 400, 500)
    }
  }
  gate.caption(false, 'late', 100, 200)
  expect(mute.mock.calls).toEqual([[true], [false]])
  expect(status.mock.calls.at(-1)?.[0]).toMatchObject({ output: 'answer', latency: { samples: 1 } })
})

it.each([true, false])('holds an early server-turn caption only until the mic settles (resumed speech: %s)', resumed => {
  const mention = vi.fn(), status = vi.fn(), mute = vi.fn()
  const gate = new PlaybackGate(status, mute, vi.fn(), mention)
  gate.started()
  for (const time of [0, 25, 50, 75]) gate.sample(time, .2, .2)
  gate.interrupt(80, true)
  gate.sample(100, 0, .2)
  gate.caption(false, 'fresh', 100, 125)
  expect(mute.mock.calls).toEqual([[true]])
  for (const time of [125, 150, 175]) gate.sample(time, resumed ? .2 : 0, .2)
  expect(status.mock.calls.at(-1)?.[0]).toMatchObject({ output: resumed ? '' : 'fresh', interrupted: resumed })
  expect(mention).not.toHaveBeenCalled()
})

it('does not unmute a manual interruption for a brief pause in the old reply', () => {
  const { gate, mute } = playback()
  gate.interrupt(0)
  for (let now = 25; now <= 900; now += 25) gate.sample(now, 0, now >= 500 && now < 600 ? 0 : .2)
  expect(mute.mock.calls).toEqual([[true]])
})

it('allows a manual interruption, never redirects input alone and bounds rolling captions', () => {
  const { gate, status, mute, redirect } = playback()
  for (let now = 25; now <= 100; now += 25) gate.sample(now, 0.2, 0)
  expect(redirect).not.toHaveBeenCalled()
  gate.interrupt(125)
  gate.caption(true, 'a'.repeat(400), 125, 230)
  gate.sample(600, 0.2, 0)
  expect(mute).toHaveBeenCalledExactlyOnceWith(true)
  gate.sample(900, 0, 0)
  gate.frameCount(3)
  gate.frameCount(1)
  expect(mute.mock.calls).toEqual([[true], [false]])
  expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ input: 'a'.repeat(320), frames: 3 }))
})

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('stops a late microphone grant after cancellation without negotiating a session', async () => {
  vi.useFakeTimers()
  const stop = vi.fn()
  const close = vi.fn()
  let grant!: (mic: MediaStream) => void
  const getUserMedia = vi.fn(() => new Promise<MediaStream>(resolve => { grant = resolve }))
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  vi.stubGlobal('Audio', class { pause = vi.fn() })
  vi.stubGlobal('RTCPeerConnection', class { close = close })
  vi.stubGlobal('RTCRtpSender', { getCapabilities: () => ({ codecs: [{ mimeType: 'video/H264' }] }) })
  const ports = { open: vi.fn(async () => {}), answer: vi.fn(), status: vi.fn(), frame: vi.fn(), end: vi.fn() }
  const peer = createLivePeer(ports)
  const pending = peer.start({ windowId: 1, revision: 1, microphone: true, image: true,
    selection: { providerId: 'official', accountId: 'one', model: 'gpt-live-1.2' } })
  await vi.advanceTimersByTimeAsync(0)
  expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ video: false }))
  peer.dispose()
  peer.dispose()
  grant({ getTracks: () => [{ stop }] } as unknown as MediaStream)
  await pending
  await vi.advanceTimersByTimeAsync(40_000)
  expect(stop).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(ports.answer).not.toHaveBeenCalled()
  expect(ports.frame).not.toHaveBeenCalled()
  expect(ports.end).not.toHaveBeenCalled()
})
