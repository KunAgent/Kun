import assert from 'node:assert/strict'
import { app, type BrowserWindow } from 'electron'

type Run = {
  started: number
  ended: number
  frames: number[]
  moves: [number, number][]
  sizes: string[]
  interruptions: number
  controlling: boolean
}

const round = (n: number) => Number(n.toFixed(3))
function p95(values: number[]) {
  assert.ok(values.length)
  return round(values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1])
}

// Windows can give the two processes different timeOrigin offsets. Bound the
// conversion error using the shortest round trip before and after each sample.
async function clock(receiver: BrowserWindow) {
  let best = { offset: 0, uncertainty: Infinity }
  for (let i = 0; i < 20; i++) {
    const before = performance.now()
    const remote: number = await receiver.webContents.executeJavaScript('performance.now()')
    const after = performance.now()
    const uncertainty = (after - before) / 2
    if (uncertainty < best.uncertainty) best = { offset: before + uncertainty - remote, uncertainty }
  }
  return best
}

/** The sink receives synthetic moves and never injects OS input. */
export class DesktopPerformance {
  private requests = 0
  private arrivals = new Map<number, number>()
  constructor(readonly relay: boolean, private accelerated: boolean) {}
  arrive(x: number) {
    this.arrivals.set(Math.round(x * 1e6), performance.now())
  }
  expiry() {
    this.requests++
    return Date.now() + (this.accelerated ? 70_000 : 600_000)
  }
  async measure(receiver: BrowserWindow) {
    const first = await clock(receiver)
    const loads: { at: number; cpu: number; workingSet: number }[] = []
    const timer = setInterval(() => {
      const processes = app.getAppMetrics()
      loads.push({
        at: performance.now(),
        cpu: processes.reduce((sum, p) => sum + p.cpu.percentCPUUsage, 0),
        workingSet: processes.reduce((sum, p) => sum + p.memory.workingSetSize, 0) / 1024
      })
    }, 1000)
    let run: Run
    try {
      run = await receiver.webContents.executeJavaScript(`(async () => {
        const el = id => document.getElementById(id)
        const control = el('control'), video = el('video'), quality = el('quality')
        const now = () => performance.now()
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
        const active = () => !control.disabled && control.getAttribute('aria-pressed') === 'true'
        const route = () => el('stream-stats').textContent.includes('${this.relay ? 'TURN 中继' : '直连'}')
        const deadline = now() + 15000
        while (control.disabled || !route()) {
          if (now() > deadline) throw Error('Requested route did not become ready')
          await pause(50)
        }
        quality.value = 'balanced'
        quality.dispatchEvent(new Event('change'))
        control.click()
        while (!active() || video.videoWidth !== 1280 || video.videoHeight !== 720) {
          if (now() > deadline) throw Error('Expected 720p control')
          await pause(50)
        }
        const frames = [], moves = [], sizes = new Set()
        let callback, interruptions = 0, available = true, lastClick = now()
        const frame = () => {
          frames.push(now())
          sizes.add(video.videoWidth + 'x' + video.videoHeight)
          callback = video.requestVideoFrameCallback(frame)
        }
        callback = video.requestVideoFrameCallback(frame)
        const started = now()
        for (let n = 0; now() - started < 35000; n++) {
          if (!active()) {
            if (available) interruptions++
            available = false
            // The fixture explicitly clicks to reacquire so later renewals are measurable.
            if (!control.disabled && now() - lastClick >= 350) { control.click(); lastClick = now() }
          } else {
            available = true
            const rect = video.getBoundingClientRect()
            const width = Math.min(rect.width, rect.height * video.videoWidth / video.videoHeight)
            const left = rect.left + (rect.width - width) / 2
            const move = new PointerEvent('pointermove', {
              clientX: left + width * (n + 20) / 800, clientY: rect.top + rect.height / 2
            })
            moves.push([Math.round((move.clientX - left) / width * 1e6), now()])
            video.dispatchEvent(move)
          }
          await pause(50)
        }
        video.cancelVideoFrameCallback(callback)
        return { started, ended: now(), frames, moves, sizes: [...sizes], interruptions, controlling: active() && route() }
      })()`)
    } finally { clearInterval(timer) }
    const last = await clock(receiver)
    const offset = (first.offset + last.offset) / 2
    const uncertainty = Math.max(first.uncertainty, last.uncertainty) + Math.abs(first.offset - last.offset) / 2
    assert.ok(uncertainty < 1, 'Clock calibration exceeded 1 ms')
    assert.ok(run.controlling && run.frames.length > 1 && run.moves.length > 0, JSON.stringify({
      controlling: run.controlling, frames: run.frames.length, moves: run.moves.length, interruptions: run.interruptions
    }))
    assert.deepEqual(run.sizes, ['1280x720'])
    const intervals = run.frames.slice(1).map((time, i) => time - run.frames[i])
    const latencies = run.moves.flatMap(([id, time]) => {
      const arrival = this.arrivals.get(id)
      return arrival === undefined ? [] : [arrival - time - offset]
    })
    assert.ok(latencies.every(ms => ms >= -uncertainty), 'Inconsistent input clock')
    const samples = loads.filter(s => s.at >= run.started + offset && s.at <= run.ended + offset)
    assert.ok(samples.length > 0)
    const mean = (key: 'cpu' | 'workingSet') => round(samples.reduce((n, s) => n + s[key], 0) / samples.length)
    return {
      route: this.relay ? 'turn' : 'direct', accelerated: this.accelerated, renewals: this.requests - 1,
      interruptions: run.interruptions, fps: round(run.frames.length * 1000 / (run.ended - run.started)),
      frameP95Ms: p95(intervals), maxFrameGapMs: round(Math.max(...intervals)),
      moves: run.moves.length, received: latencies.length, inputP95Ms: p95(latencies), clockErrorMs: round(uncertainty),
      cpuPct: mean('cpu'), summedWorkingSetMiB: mean('workingSet')
    }
  }
}
