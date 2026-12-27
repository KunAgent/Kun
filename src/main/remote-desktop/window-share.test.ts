import { expect, it } from 'vitest'
import { pickWindow, windowChoices, WINDOW_DISPLAY, WindowShare } from './window-share'

const screen = { id: 1, primary: true, label: 'Desktop', fingerprint: 'physical', rotation: 0, pixelWidth: 1920, pixelHeight: 1080 }
const windows = [{ id: 'window:11:0', name: 'Notes' }, { id: 'window:12:0', name: 'Notes' }]

it('offers only an opaque source without OS metadata and invalidates the previous selection', () => {
  const policy = new WindowShare()
  expect(policy.sources([screen])).toEqual([screen])
  policy.restrict(true)
  const first = policy.sources([screen])
  expect(first).toHaveLength(1)
  expect(first[0].id).toBe(WINDOW_DISPLAY)
  expect(JSON.stringify(first)).not.toContain('physical')
  expect(policy.sources([screen])).toEqual(first)
  expect(policy.sources([])).toEqual([])
  expect(policy.sources(first)).toEqual([])
  policy.restrict(false)
  expect(policy.sources([screen])).toEqual([screen])
  policy.restrict(true)
  expect(policy.sources([screen])[0].fingerprint).not.toEqual(first[0].fingerprint)
})

it('excludes Kun, empty names, monitors and malformed sources; duplicate titles stay distinct', async () => {
  expect(windowChoices([...windows, { id: 'screen:1:0', name: 'Screen' }, { id: 'window:4:0', name: ' ' },
    { id: 'window:5:x', name: 'Bad' }], ['window:11:1'])).toEqual([windows[1]])
  let lists = 0
  const picked = await pickWindow(async () => ++lists === 1 ? windows : [...windows].reverse(), async () => 1, () => true)
  expect(picked).toBe(windows[1])
})

it('never falls back to a screen on cancel, target loss, title change, or revocation', async () => {
  for (const fresh of [[], [windows[0]], [{ ...windows[1], name: 'Private' }], [{ id: 'screen:1:0', name: 'Notes' }]]) {
    let lists = 0
    expect(await pickWindow(async () => ++lists === 1 ? windows : fresh, async () => 1, () => true)).toBeUndefined()
  }
  expect(await pickWindow(async () => windows, async () => -1, () => true)).toBeUndefined()
  let active = true
  expect(await pickWindow(async () => windows, async () => { active = false; return 1 }, () => active)).toBeUndefined()
  let lists = 0
  expect(await pickWindow(async () => { if (++lists === 2) active = false; return windows }, async () => 1,
    () => lists < 2 || active)).toBeUndefined()
})
