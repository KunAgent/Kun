import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { app, type BrowserWindow } from 'electron'

export async function relay(binary: string) {
  const credential = randomUUID()
  const child = spawn(binary, [], { env: { ...process.env, KUN_FIXTURE_TURN_SECRET: credential }, stdio: ['pipe', 'pipe', 'inherit'] })
  const exited = once(child, 'exit')
  const [data] = await Promise.race([once(child.stdout, 'data'), exited.then(() => { throw Error('TURN fixture failed to start') })])
  const address = data.toString().trim()
  assert.match(address, /^[0-9.]+:[0-9]+$/)
  return {
    config: { urls: 'turn:' + address, username: 'fixture', credential },
    stop: async () => { if (!child.stdin.destroyed) child.stdin.end(); await exited }
  }
}

export async function startRouteTest(binary: string) {
  const first = await relay(binary)
  const second = await relay(binary).catch(async error => { await first.stop(); throw error })
  let selected = first
  let rejectRelay = false
  const calls: string[] = []
  return {
    servers: () => [rejectRelay ? { ...selected.config, credential: 'unavailable' } : selected.config],
    signal(method: string) { if (method !== 'desktop.signal.ice') calls.push(method) },
    stop: async () => { await Promise.all([first.stop(), second.stop()]) },
    async exercise(window: BrowserWindow, inputs: () => number) {
      const evaluate = (code: string) => window.webContents.executeJavaScript(code)
      const wait = async (name: string, condition: string, signal: () => boolean = () => true) => {
        const until = Date.now() + 19000
        while (!signal() || !await evaluate(condition)) {
          if (Date.now() > until) throw Error(name + ' ' + JSON.stringify({ calls, state: await evaluate('window.routeState()'), ice: await evaluate('window.routeEvidence()') }))
          await new Promise(resolve => setTimeout(resolve, 75))
        }
      }
      await evaluate(`(() => {
        const el = id => document.getElementById(id)
        const stats = RTCPeerConnection.prototype.getStats, errors = []
        let pc
        RTCPeerConnection.prototype.getStats = function(...args) {
          if (pc !== this) {
            pc = this
            pc.addEventListener('icecandidateerror', event => errors.push(event.errorCode))
            pc.addEventListener('icecandidate', event => errors.push(event.candidate?.type ?? 'complete'))
          }
          return stats.apply(this, args)
        }
        window.routeEvidence = async () => {
          if (!pc || pc.connectionState === 'closed') return {errors}
          const reports = await pc.getStats()
          const transport = [...reports.values()].find(r => r.type === 'transport' && r.selectedCandidatePairId)
          const pairs = [...reports.values()].filter(r => r.type === 'candidate-pair').map(r => ({
            selected: r.id === transport?.selectedCandidatePairId, state: r.state, nominated: r.nominated,
            local: reports.get(r.localCandidateId)?.candidateType, remote: reports.get(r.remoteCandidateId)?.candidateType,
            received: r.bytesReceived
          }))
          const candidates = sdp => [...(sdp || '').matchAll(/ typ (host|relay|srflx|prflx)/g)].map(m=>m[1])
          return {errors, policy:pc.getConfiguration().iceTransportPolicy, gathering:pc.iceGatheringState, pairs,
            local:candidates(pc.localDescription?.sdp),remote:candidates(pc.remoteDescription?.sdp)}
        }
        window.routeState = () => ({
          mode: el('mode').textContent, link: el('stream-stats').textContent,
          ready: !el('control').disabled, control: el('control').getAttribute('aria-pressed') === 'true',
          frames: el('video').getVideoPlaybackQuality().totalVideoFrames,
          error: el('overlay-detail').textContent, button: el('switch-route').textContent
        })
        window.switchRoute = () => el('switch-route').click()
        window.movePointer = () => {
          const rect = el('video').getBoundingClientRect()
          el('video').dispatchEvent(new PointerEvent('pointermove', { clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 }))
        }
      })()`)
      const checkInput = async () => {
        const before = inputs()
        await evaluate('movePointer()')
        await wait('input delivery', 'routeState().control', () => inputs() > before)
      }
      await wait('first direct frame', "routeState().ready && routeState().link.includes('直连')")
      // The production viewer refuses control in a hidden or unfocused window. Exercise
      // that boundary using a real foreground receiver, not a mocked document.hasFocus.
      window.show()
      if (process.platform === 'darwin') app.focus({ steal: true })
      window.focus()
      await wait('foreground receiver', '!document.hidden && document.hasFocus() && routeState().ready')
      await evaluate("window.originalStream = document.getElementById('video').srcObject; if (!routeState().control) document.getElementById('control').click(); void 0")
      await wait('acquire', 'routeState().control')
      await wait('direct renewal', 'routeState().control', () => calls.includes('desktop.session.get'))
      assert.equal(calls.filter(value => value === 'desktop.session.reconnect').length, 0)
      await checkInput()
      rejectRelay = true
      await evaluate('switchRoute()')
      await wait('unavailable relay preserves direct', "routeState().control && routeState().link.includes('直连') && document.getElementById('error-message').textContent.includes('新线路暂时不可用')")
      await checkInput()
      rejectRelay = false
      await evaluate('switchRoute()')
      await wait('direct to TURN', "routeState().control && routeState().link.includes('TURN 中继')")
      await checkInput()
      const before = await evaluate('routeState()')
      await evaluate('window.firstRelayTrack = window.originalStream.getVideoTracks()[0]; void 0')
      const restarts = () => calls.filter(value => value === 'desktop.session.reconnect').length
      const count = restarts()
      await wait('scheduled TURN renewal', "routeState().control && routeState().link.includes('TURN 中继')", () => restarts() > count)
      await wait('relay handoff', 'routeState().ready && routeState().control && originalStream.getVideoTracks()[0] !== firstRelayTrack && routeState().frames > ' + (before.frames + 12),
        () => calls.filter(value => value === 'desktop.session.answer').length >= 3)
      selected = second
      const cut = Date.now(), beforeCut = await evaluate('routeState()')
      await first.stop()
      await wait('replacement TURN media', "routeState().ready && routeState().link.includes('TURN 中继') && routeState().frames > " + (beforeCut.frames + 8),
        () => restarts() > count + 1)
      const recoveredMs = Date.now() - cut
      const recovered = await evaluate('routeState()')
      assert.equal(recovered.control, false, 'an interrupted connection must require explicit control')
      assert.ok(recovered.frames > before.frames)
      await evaluate("document.getElementById('control').click()")
      await wait('explicit reacquisition', 'routeState().control')
      await checkInput()
      await evaluate('switchRoute()')
      await wait('return to direct', "routeState().ready && routeState().link.includes('直连')")
      await checkInput()
      assert.equal(await evaluate("document.getElementById('video').srcObject === window.originalStream"), true)
      return { directRenewal: true, failedRoutePreserved: true, turnRenewal: true, replacementRelay: true,
        recoveredMs, returnedDirect: true, sameStream: true, inputs: inputs() }
    }
  }
}
