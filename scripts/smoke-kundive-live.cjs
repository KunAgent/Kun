'use strict'
// Run with Electron and an electron-vite output directory. Exercise the built
// UI + sandboxed preload; synthetic mic only, no native helper or API requests.
const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { app, BrowserWindow } = require('electron')
const dir = mkdtempSync(join(tmpdir(), 'kun-live-smoke-'))
const build = resolve(process.argv.slice(1).filter(arg => !arg.startsWith('--'))[1] || 'out')
app.setPath('userData', dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('mute-audio')
app.dock?.hide()

// Inject only in the isolated test preload. Explicitly deny OS media requests
// below as well, so an error in this fixture cannot open a physical device.
function syntheticInput() {
  const ipc = require('electron').ipcRenderer
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async constraints => {
    if (constraints.video || !constraints.audio) throw Error('Not audio-only')
    const ctx = new AudioContext()
    const dest = ctx.createMediaStreamDestination()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    gain.gain.value = 0
    osc.connect(gain).connect(dest)
    osc.start()
    await ctx.resume()
    ipc.on('fixture:speak', (_, value) => { gain.gain.value = value })
    const [mic] = dest.stream.getAudioTracks()
    const timer = setInterval(() => {
      if (mic.readyState === 'ended') {
        clearInterval(timer)
        void ctx.close()
        ipc.send('fixture:ended')
      }
    }, 30)
    return dest.stream
  } })
  const NativeAudio = Audio
  globalThis.Audio = class extends NativeAudio {
    get muted() { return super.muted }
    set muted(value) { super.muted = value; ipc.send('fixture:muted', super.muted) }
  }
}

// Stand-in for the remote Live endpoint. No ICE servers, keys or account.
async function answer(offer) {
  const connection = new RTCPeerConnection({ iceServers: [] })
  const audio = new AudioContext()
  const out = audio.createMediaStreamDestination()
  const osc = audio.createOscillator()
  const gain = audio.createGain()
  gain.gain.value = 0
  osc.connect(gain).connect(out)
  osc.start()
  await audio.resume()
  const movie = document.createElement('video')
  movie.muted = true
  const canvas = document.createElement('canvas')
  const draw = canvas.getContext('2d')
  const report = window.report = { colors: [], redirects: 0, closed: false, packets: 0, energy: 0 }
  connection.ontrack = ({ track }) => {
    if (track.kind === 'audio') {
      // Consume the remote stream too. Without a sink, Chromium can receive
      // packets without decoding any PCM or advancing totalAudioEnergy.
      const sink = new Audio()
      sink.srcObject = new MediaStream([track])
      document.body.appendChild(sink)
      void sink.play()
      const meter = audio.createAnalyser()
      audio.createMediaStreamSource(new MediaStream([track])).connect(meter)
      const samples = new Float32Array(meter.fftSize)
      setInterval(() => {
        meter.getFloatTimeDomainData(samples)
        if (samples.some(v => Math.abs(v) > 0.02)) report.decoded = true
      }, 25)
      return
    }
    movie.srcObject = new MediaStream([track])
    void movie.play()
    const received = () => {
      draw.drawImage(movie, 0, 0)
      const [r,, b] = draw.getImageData(5, 5, 1, 1).data
      if (Math.abs(r - b) > 90) report.colors.push(r > b ? 'red' : 'blue')
      movie.requestVideoFrameCallback(received)
    }
    movie.requestVideoFrameCallback(received)
  }
  window.sample = async () => {
    const stats = await connection.getStats()
    const audioTrack = connection.getReceivers().find(receiver => receiver.track.kind === 'audio')?.track
    report.audio = audioTrack && [audioTrack.muted, audioTrack.readyState, audio.state, document.querySelector('audio')?.paused]
    stats.forEach(item => {
      if (item.type === 'inbound-rtp' && item.kind === 'audio') {
        report.packets = item.packetsReceived
        report.energy = item.totalAudioEnergy
      }
    })
    return report
  }
  window.jpeg = color => {
    draw.fillStyle = color
    draw.fillRect(0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg').split(',')[1]
  }
  connection.ondatachannel = ({ channel }) => {
    const google = channel.label === 'events'
    report.label = channel.label
    const send = data => channel.send(JSON.stringify(data))
    window.say = (value, delta, start) => {
      gain.gain.value = value
      if (google) {
        send({ event_type: 'output.transcript.start', source: 'model', transcript_id: delta })
        send({ event_type: 'output.transcript.delta', source: 'model', transcript_id: delta, text: delta })
        return
      }
      send({ type: 'session.output_transcript.delta', delta, start_ms: start, end_ms: start + 100 })
    }
    // No gap on the RTP stream: only the correction and a new transcript
    // separate the interrupted audio from the next reply. Send a stale delta too.
    window.correct = () => {
      if (google) {
        send({ event_type: 'output.interrupted' })
        send({ event_type: 'output.transcript.delta', source: 'user', text: 'correction' })
        send({ event_type: 'output.transcript.delta', source: 'model', transcript_id: 'original', text: 'late' })
      } else {
        send({ type: 'session.input_transcript.delta', delta: 'correction', start_ms: 315, end_ms: 610 })
        send({ type: 'session.output_transcript.delta', delta: 'late', start_ms: 215, end_ms: 315 })
      }
    }
    channel.onopen = () => {
      send(google ? { event_type: 'interaction.connected' } : { type: 'session.started' })
      send(google ? { event_type: 'output.transcript.delta', source: 'user', text: 'hello' } :
        { type: 'session.input_transcript.delta', delta: 'hello', start_ms: 0, end_ms: 100 })
      window.say(0.25, 'original', 110)
    }
    channel.onmessage = ({ data }) => {
      const event = JSON.parse(data)
      if (event.type === 'session.instructions.append' && event.content) report.redirects++
      if (google ? event.event_type === 'interaction.cancel' : event.type === 'session.close') {
        report.closed = true
        send(google ? { event_type: 'interaction.cancelled' } : { type: 'session.closed' })
      }
    }
  }
  await connection.setRemoteDescription({ type: 'offer', sdp: offer })
  connection.addTrack(out.stream.getAudioTracks()[0], out.stream)
  await connection.setLocalDescription(await connection.createAnswer())
  if (connection.iceGatheringState !== 'complete') await new Promise(resolve => {
    connection.onicegatheringstatechange = () => { if (connection.iceGatheringState === 'complete') resolve() }
  })
  return connection.localDescription.sdp
}

async function run() {
  const preload = join(dir, 'preload.cjs')
  writeFileSync(preload, `(${syntheticInput})();\n` + readFileSync(join(build, 'preload/kundive.cjs'), 'utf8'))
  const url = pathToFileURL(join(build, 'renderer/kundive.html')).href
  const options = { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  const server = new BrowserWindow({ show: false, webPreferences: options })
  const panel = new BrowserWindow({ show: false, width: 320, height: 88, useContentSize: true,
    webPreferences: { ...options, preload, additionalArguments: [`--kundive-panel=${encodeURIComponent(url)}`] } })
  const wc = panel.webContents
  wc.session.setPermissionCheckHandler(() => false)
  wc.session.setPermissionRequestHandler((_sender, _permission, callback) => callback(false))
  wc.session.webRequest.onBeforeRequest((details, cb) => cb({ cancel: /^https?:|^wss?:/.test(details.url) }))
  wc.on('preload-error', (_e, _path, err) => console.error(err.message))
  const remote = js => server.webContents.executeJavaScript(js)
  const local = js => wc.executeJavaScript(js, true)
  const wait = async (label, check) => {
    const end = Date.now() + 9000
    while (!await check()) {
      if (failure || Date.now() > end) {
        console.error('Synthetic peer state:', await remote('window.sample?.()'))
        throw Error(`Failed: ${label} (${await local('document.body.innerText.slice(0,280)')})`)
      }
      await new Promise(resolve => setTimeout(resolve, 40))
    }
  }
  const button = label => `Array.from(document.querySelectorAll('button')).find(b=>!b.disabled && b.textContent.includes(${JSON.stringify(label)}))`
  const tap = async label => {
    await wait(label, () => local(`!!(${button(label)})`))
    await local(`${button(label)}.click()`)
  }
  await server.loadURL('data:text/html,<title>Local synthetic WebRTC peer</title>')
  const google = process.argv.includes('--gemini')
  const selection = { providerId: 'fixture', accountId: 'test', model: google ? 'gemini-live-1' : 'gpt-live-1.2' }
  const control = process.argv.includes('--drive')
  const planner = { providerId: 'test', accountId: 'planner', model: 'fixture-text' }
  const config = { language: 'en', platform: process.platform, selection: planner, revision: 1,
    models: control ? [{ ...planner, name: 'Test planner', vision: false }] : [],
    canOperate: control, liveAccounts: [{ ...selection, name: 'Local fixture' }],
    speech: { ready: false, system: control, recipient: '' }, state: { phase: 'idle', step: 0 } }
  const muted = []
  let id, ended = false, count = 0, offers = 0, failure
  wc.ipc.on('fixture:ended', () => { ended = true })
  wc.ipc.on('fixture:muted', (_event, value) => muted.push(value))
  const handle = (name, fn) => wc.ipc.handle(`kundive:${name}`, (_event, arg) => fn(arg))
  handle('config', () => config)
  handle('layout', layout => panel.setContentSize(...({ compact: [320, 88], expanded: [460, 740], drive: [440, 438] })[layout]))
  handle('permissions', kind => { assert.equal(kind, 'live-screen'); return { screen: true, accessibility: control, input: control } })
  handle('live-windows', () => [{ id: 3, app: 'Synthetic', title: 'Sample window' }])
  handle('live-start', request => {
    id = request.id
    assert.deepEqual(request, { id, windowId: 3, selection, image: true, microphone: true, revision: 1,
      ...(control && { drive: { mode: 'operate', selection: planner, language: 'en', controls: true, matchTarget: true } }) })
    wc.send('kundive:state', { phase: 'listening', step: 0, live: true })
  })
  handle('live-exchange', async input => {
    offers++
    assert.equal(input.id, id)
    assert.match(input.sdp, /H264\/90000/i)
    assert.match(input.sdp, /opus\/48000/i)
    return remote(`(${answer})(${JSON.stringify(input.sdp)})`)
  })
  handle('live-frame', active => {
    assert.equal(active, id)
    return remote(`jpeg('${Math.floor(count++ / 2) % 2 ? 'blue' : 'red'}')`)
  })
  const hints = [], marks = []
  handle('live-mention', hint => { hints.push(hint) })
  handle('annotate', mark => { marks.push(mark) })
  // Stand in for Main's speech pipe and action receipts. No OS input or real approval tokens.
  const drive = { ready: true, speaking: false, instruction: 'Rename title', partial: '', revision: 1, tentative: false }
  let approvals = 0, pauses = 0
  if (control) {
    handle('drive-pause', () => {
      pauses++
      wc.send('kundive:state', { live: true, step: 1, phase: 'paused', drive })
    })
    handle('approve', token => {
      assert.equal(token, 'synthetic-only')
      approvals++
      wc.send('kundive:state', { live: true, step: 1, phase: 'listening', drive, verifiedCount: 1, message: 'Test receipt' })
    })
  }
  handle('live-end', ({ code }) => { failure = code || 'early exit'; console.error('Live ended:', failure) })
  handle('stop', () => wc.send('kundive:state', { phase: 'stopped', step: 0 }))
  await panel.loadURL(url)
  await tap('Live')
  await tap('Request')
  await tap('Sample window')
  assert.equal(offers, 0)
  if (control) {
    await tap('Operate')
    await wait('planner disclosure', () => local(`document.querySelector('.sharing')?.textContent.includes('test / planner / fixture-text')`))
  }
  assert.equal(await local('document.querySelectorAll(".live-consent input:checked").length'), 0)
  const grants = ['Continuous microphone', 'Selected window', ...(control ? ['Use system speech', 'Match Live replies'] : [])]
  for (const label of grants) {
    await local(`Array.from(document.querySelectorAll('.live-consent label')).find(el => el.textContent.includes(${JSON.stringify(label)})).click()`)
  }
  await tap('Start Live')
  await wait('bidirectional audio and captions', () => local('document.body.innerText.includes("original") && document.body.innerText.includes("hello")'))
  await wait('two different decoded frames + RTP stats', async () => {
    const { colors } = await remote('sample()')
    return colors.includes('red') && colors.includes('blue') && await local('/Frames sent [1-9]/.test(document.body.innerText)')
  })
  const before = await remote('sample()')
  assert.equal(before.label, google ? 'events' : 'oai-events')
  if (control) assert.deepEqual(hints, [{ id, text: 'original' }])
  else {
    assert.deepEqual(hints, [])
    await local(`document.querySelector('[aria-label$="· circle"]').click()`)
    await tap('Clear annotation')
    await wait('local annotation', () => marks.length === 2)
    assert.deepEqual(marks, [{ shape: 'circle' }, { shape: 'clear' }])
  }
  if (control) {
    const proposal = { live: true, phase: 'approval', step: 1, approvalId: 'synthetic-only', expiresAt: Date.now() + 30_000,
      action: { kind: 'setText', label: 'Title', text: 'Sample' } }
    wc.send('kundive:state', { ...proposal, drive: { ...drive, tentative: true } })
    await wait('provisional step disabled', () => local(`document.querySelector('.approval button.primary')?.disabled`))
    assert.equal(approvals, 0)
    wc.send('kundive:state', { ...proposal, drive })
    await tap('Approve once')
    await wait('local receipt', () => local(`document.body.innerText.includes('Test receipt')`))
    assert.equal(approvals, 1)
    const decoded = (await remote('sample()')).colors.length
    await wait('media still streaming after receipt', async () => (await remote('sample()')).colors.length > decoded)
  }
  wc.send('fixture:speak', 0.35)
  await wait('automatic barge-in', async () => muted.at(-1) && (await remote('sample()')).redirects === (google ? 0 : 1))
  await remote(control ? 'correct()' : 'say(0, "late", 215)')
  assert.ok(!before.decoded)
  await wait('speech delivered during mute', async () => (await remote('sample()')).decoded)
  wc.send('fixture:speak', 0)
  if (control) {
    await new Promise(resolve => setTimeout(resolve, 125))
    assert.equal(muted.at(-1), true)
  } else await wait('silence recovery', () => muted.at(-1) === false)
  await remote('say(0.2, "corrected", 730)')
  await wait('playback resumed with new output', () => muted.at(-1) === false && local('document.body.innerText.includes("corrected")'))
  assert.equal(await local('/late|original/.test(document.body.innerText)'), false)
  assert.ok(!hints.some(hint => hint.text.includes('late')))
  await tap('Interrupt')
  await wait('button interrupt', async () => muted.at(-1) && (await remote('sample()')).redirects === (google ? 0 : 2))
  if (control) {
    await wait('control paused', () => local(`!!(${button('Recheck & resume')})`))
    assert.equal(pauses, 1)
    assert.equal(approvals, 1)
  }
  const after = await remote('sample()')
  assert.ok(after.packets > before.packets)
  await tap('Stop')
  await wait('close event, tracks released', async () => ended && (await remote('sample()')).closed)
  const frames = count
  await new Promise(resolve => setTimeout(resolve, 1150))
  assert.equal(count, frames)
  assert.equal(offers, 1)
  assert.equal(failure, undefined)
  assert.equal(await local('!!document.querySelector(".live-consent:disabled") && !document.body.innerText.includes("hello")'), true)
  console.log(`PASS: KunDive Live ${selection.model} sandbox${control ? ' + simulated Drive approval, receipt, gapless reply and pause' : ''}, Opus packets ${before.packets} -> ${after.packets}, ${frames} JPEGs, decoded red/blue video, speech + manual interrupts, stop`)
}
const timeout = setTimeout(() => { console.error('Live smoke timed out'); app.exit(1) }, 35_000)
app.whenReady().then(run).then(() => { clearTimeout(timeout); app.exit(0) }, error => { console.error(error); app.exit(1) })
