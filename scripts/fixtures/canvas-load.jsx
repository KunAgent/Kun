import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CanvasWorkspace } from '../../src/renderer/src/components/infinite-canvas/CanvasWorkspace'
import { newBoard } from '../../src/renderer/src/components/infinite-canvas/canvas-model'
import '../../src/renderer/src/components/infinite-canvas/infinite-canvas.css'
import { reads, sinks, started, terminals, tick } from './canvas-load-mocks'

if (BENCH_MIXED) window.kunGui = { openExternal() {} }
const columns = Math.ceil(Math.sqrt(BENCH_COUNT))
const cards = Array.from({ length: BENCH_COUNT }, (_, i) => {
  const kind = !BENCH_MIXED ? 'agent' : i % 20 === 1 ? 'browser' : i % 10 === 2 ? 'terminal' : 'agent'
  const id = `${kind}-${i}`
  return { id, title: id, kind, threadId: kind === 'agent' ? id : undefined, url: kind === 'browser' ? 'https://canvas.test/' : undefined,
    x: i % columns * 490, y: Math.floor(i / columns) * 360, width: 470, height: 340, z: i + 1 }
})
const expected = kind => cards.filter(card => card.kind === kind).length
const agents = expected('agent'), browsers = expected('browser'), shells = expected('terminal')
function Fixture() {
  const [board, change] = useState(() => ({ ...newBoard('/benchmark'), view: { x: 10, y: 10, zoom: .8 }, cards }))
  return <CanvasWorkspace active board={board} change={change} left={0} status="saved" onOpenThread={async () => {}} />
}
const root = document.createElement('div')
root.style.display = 'contents'
document.body.append(root)
createRoot(root).render(<Fixture />)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const guests = () => Array.from(document.querySelectorAll('webview'), view => view.getWebContentsId()).join(',')
let initialGuests, initialStreams

// The first card lives at world (0,0). Its transformed bounds let us check
// the effective zoom (including any temporary counter-scale), not just CSS.
function checkCamera(stage, pinching) {
  const viewport = stage.getBoundingClientRect()
  const first = stage.querySelector('[data-window="agent-0"]').getBoundingClientRect()
  const zoom = first.width / cards[0].width
  const x = first.left - viewport.left, y = first.top - viewport.top
  const dx = pinching ? 500 - viewport.left : 10, dy = pinching ? 360 - viewport.top : 10
  const expectedX = dx + (10 - dx) * zoom / .8, expectedY = dy + (10 - dy) * zoom / .8
  if (!(zoom > 0) || Math.abs(expectedX - x) > 1 || Math.abs(expectedY - y) > 1 || (!pinching && Math.abs(zoom - .8) > .001)) {
    throw Error(`Camera drift: ${x}, ${y} at ${zoom}`)
  }
}

function checkOverview(stage) {
  checkCamera(stage, false)
  const viewport = stage.parentElement.getBoundingClientRect()
  for (const el of stage.querySelectorAll('.ic-card[data-kind=agent]')) {
    const box = el.getBoundingClientRect()
    if (box.right <= viewport.left || box.left >= viewport.right || box.bottom <= viewport.top || box.top >= viewport.bottom) continue
    const log = el.querySelector('[role=log]')
    if (!log?.querySelector('[data-message-id="99"]') || !log.lastElementChild?.textContent.includes(el.dataset.window)) {
      throw Error(`Missing visible transcript or live tail: ${el.dataset.window}`)
    }
  }
}
window.ready = async () => {
  const filled = () => document.querySelectorAll('[data-kind=terminal][aria-label*="scrollback-ready"]').length === shells
  const ready = () => (!BENCH_PREFILL || filled()) && sinks.size === agents && terminals.size === shells && document.querySelectorAll('webview').length === browsers &&
    !document.querySelector('.canvas-browser-stage[aria-busy=true], .canvas-browser-message, .canvas-terminal-status')
  for (let i = 0; i < 100 && !ready(); i++) {
    document.querySelectorAll('.ic-start button').forEach(button => button.click())
    await wait(100)
  }
  if (!ready()) throw Error(`Incomplete startup: ${sinks.size} sessions, ${terminals.size} terminals, ${document.querySelectorAll('webview').length} guests`)
  initialGuests = guests()
  initialStreams = new Map(sinks)
  let frame = 0
  setInterval(() => { sinks.forEach(sink => sink.onDeltas([])); tick(++frame) }, 50)
  await wait(1200)
  checkOverview(document.querySelector('.ic-stage'))
}
window.sample = async phase => {
  const stage = document.querySelector('.ic-stage')
  const space = stage.parentElement
  const levels = new Set(), samples = []
  const initial = reads
  let prev, start, step = -1, last = 0, focused = false
  while (true) {
    const t = await new Promise(resolve => requestAnimationFrame(resolve))
    start ??= t
    if (prev) samples.push(t - prev)
    prev = t
    const elapsed = t - start
    if (phase === 'zoom' && !levels.has(space.dataset.detail)) checkCamera(stage, true)
    levels.add(space.dataset.detail)
    focused ||= !!document.querySelector('[data-spotlight=true]')
    if (phase === 'focus') {
      const next = Math.floor(elapsed / 500)
      if (next !== step && next < 8) {
        step = next
        if (step % 2) stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        else document.querySelectorAll('.ic-title')[step / 2].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      }
    } else {
      const position = Math.sin(Math.min(1, elapsed / 4000) * Math.PI * 2) ** 2
      const delta = position - last
      last = position
      const zoom = phase === 'zoom'
      stage.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: zoom, clientX: 500, clientY: 360,
        deltaX: zoom ? 0 : delta * 740, deltaY: delta * (zoom ? 145 : 420) }))
    }
    if (elapsed >= 4000) break
  }
  await wait(250)
  checkOverview(stage)
  for (const [id, sink] of initialStreams) if (sinks.get(id) !== sink) throw Error('Rebound stream: ' + id)
  if (document.querySelector('.ic-zooming, .ic-half')) throw Error('Stale compositor hint after ' + phase)
  if (initialGuests !== guests() || started !== shells || terminals.size !== shells || document.querySelector('.canvas-terminal-status, .canvas-browser-message')) throw Error('Lost a guest or terminal during ' + phase)
  if (sinks.size !== agents || reads === initial || (phase === 'zoom' && levels.size < 3) || (phase === 'focus' && (!focused || document.querySelector('[data-spotlight=true]')))) throw Error('Incomplete workload: ' + phase)
  samples.sort((a, b) => a - b)
  return {
    browsers, shells, messages: document.querySelectorAll('.canvas-agent-message').length,
    frames: samples.length, p95ms: +samples[Math.floor(samples.length * .95)].toFixed(1), worstMs: +samples.at(-1).toFixed(1),
    over25ms: samples.filter(x => x > 25).length, reads: reads - initial, levels: [...levels]
  }
}

// Use actual pointer capture, not synthetic DOM mouse events. Exercise an agent,
// a webview and an xterm together when CANVAS_MIXED=1. Keep out of measured phases.
const get = selector => {
  const el = document.querySelector(selector)
  if (!el) throw Error(`Not found: ${selector}`)
  return el
}
const click = async selector => { get(selector).click(); await wait(160) }
const groupOrigin = () => get('[data-move-group]').getBoundingClientRect()
window.beginGroup = async () => {
  await click('[aria-keyshortcuts="G"]')
  const stage = get('.ic-stage[data-tool=group]').getBoundingClientRect()
  return { x: stage.left + 3, y: stage.top + 5, dx: 860, dy: 180 }
}
let origin
window.createGroup = async () => {
  const size = document.querySelectorAll('.ic-members [aria-pressed=true]').length
  if (size !== 3) throw Error(`Expected 3 selected windows, got ${size}`)
  await click('.ic-sheet .ic-primary')
  origin = groupOrigin()
  return { x: origin.x + 68, y: origin.y + origin.height / 2, dx: 45, dy: 30 }
}
window.checkGroup = async () => {
  const moved = groupOrigin()
  if (Math.abs(moved.x - origin.x - 45) > 1 || Math.abs(moved.y - origin.y - 30) > 1) throw Error('Incorrect group drag')
  await click('[data-move-group] button[aria-expanded=true]')
  const size = document.querySelectorAll('.ic-group-list button').length
  if (size !== 3 || document.querySelectorAll('.ic-card[inert]').length !== 3) throw Error('Incorrect compact projection')
  await click('.ic-group-list button')
  get('[data-window="agent-0"][data-spotlight=true]')
  get('.ic-stage').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await wait(350)
  await click('[data-move-group] button[aria-expanded=false]')
  await click('[data-move-group] button:last-child')
  await click('.ic-sheet .ic-danger')
  if (document.querySelector('.ic-group, .ic-card[inert]') || document.querySelectorAll('.ic-card').length !== cards.length) throw Error('Incorrect ungroup')
  if (guests() !== initialGuests || started !== shells || terminals.size !== shells) throw Error('Lost a guest or terminal during grouping')
  for (const [id, sink] of initialStreams) if (sinks.get(id) !== sink) throw Error(`Rebound ${id} while grouping`)
  return { members: size, streams: sinks.size, shells, browsers }
}
