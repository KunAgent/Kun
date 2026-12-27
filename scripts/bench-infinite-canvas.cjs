// node scripts/bench-infinite-canvas.cjs — production React, real Electron, no user profile or backend.
// CANVAS_COUNT=100 CANVAS_MIXED=1 CANVAS_ROUNDS=10 node scripts/bench-infinite-canvas.cjs
// CANVAS_GROUPS=1 runs a real pointer + group lifecycle check after measurement.
// Add CANVAS_PREFILL=1 to start with full terminal scrollback before measuring.
const count = Number(process.env.CANVAS_COUNT ?? 20)
const rounds = Number(process.env.CANVAS_ROUNDS ?? 2)
const mixed = process.env.CANVAS_MIXED === '1'
const prefill = process.env.CANVAS_PREFILL === '1'
if (prefill && !mixed) throw Error('CANVAS_PREFILL requires CANVAS_MIXED=1')
if (!Number.isInteger(count) || count < 10 || count > 100 || !Number.isInteger(rounds) || rounds < 1 || rounds > 200) {
  throw Error('Expected CANVAS_COUNT=10..100, CANVAS_ROUNDS=1..200')
}
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kun-canvas-bench-'))
  try {
    const mock = path.resolve(__dirname, 'fixtures/canvas-load-mocks.js')
    await require('esbuild').build({
      entryPoints: [path.resolve(__dirname, 'fixtures/canvas-load.jsx')], bundle: true, jsx: 'automatic',
      outfile: path.join(dir, 'bundle.js'), minify: true, alias: { '@shared': path.resolve(__dirname, '../src/shared') },
      define: { BENCH_COUNT: String(count), BENCH_MIXED: String(mixed), BENCH_PREFILL: String(prefill), 'process.env.NODE_ENV': '"production"' },
      plugins: [{ name: 'isolated-runtime', setup(build) {
        build.onResolve({ filter: /(?:^react-i18next|\/(?:agent\/registry|store\/chat-store|canvas-agent-session|CanvasTeam|CanvasInspector|terminal\/terminal-backend|terminal\/terminal-settings|CanvasFile|WorkbenchSurfaceErrorBoundary|workbench\/rail-collapse|i18n))$/ }, () => ({ path: mock }))
      }}]
    })
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'"><title>Kun · Canvas benchmark</title><link rel=stylesheet href=bundle.css><style>*{box-sizing:border-box}body{margin:0;display:flex;height:100vh;font:14px system-ui;--ds-bg-canvas:#141518;--ds-text:#eee;--ds-text-muted:#939baa;--ds-surface-card:#212327;--ds-border:#444;--ds-accent:#719fff}button,textarea{color:inherit;background:transparent;border:none}</style><body><script src=bundle.js></script>`)
    const result = spawnSync(require('electron'), [`--user-data-dir=${dir}/profile`, __filename, dir], { stdio: 'inherit', timeout: 45000 + rounds * 30000 })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}
async function measure() {
  const { app, BrowserWindow, screen, session } = require('electron')
  await app.whenReady()
  let pages = 0
  if (mixed) {
    // Intercept the fixture origin entirely in this disposable Electron profile.
    const guest = session.fromPartition('persist:kun-dev-preview')
    guest.protocol.handle('https', request => {
      if (request.url !== 'https://canvas.test/') return new Response(null, { status: 404 })
      pages++
      return new Response(`<!doctype html><title>Benchmark</title><body style="background:#202328;color:white;font:16px system-ui"><h1>Canvas</h1><output></output><script>
        let n=0; setInterval(()=>document.querySelector('output').value='Load '+(++n), 100)
      </script>`, { headers: { 'content-type': 'text/html' } })
    })
    guest.setPermissionRequestHandler((_wc, _permission, done) => done(false))
  }
  const win = new BrowserWindow({ width: 1280, height: 820, show: false, webPreferences: { webviewTag: mixed, sandbox: true, contextIsolation: true, nodeIntegration: false } })
  const wc = win.webContents
  wc.on('will-attach-webview', (event, prefs, params) => {
    if (params.src !== 'https://canvas.test/' || params.partition !== 'persist:kun-dev-preview') event.preventDefault()
    delete prefs.preload
    prefs.nodeIntegration = false
    prefs.sandbox = true
    prefs.contextIsolation = true
  })
  wc.on('console-message', event => { if (event.level === 'error') console.error(event.message) })
  await win.loadFile(path.join(process.argv.at(-1), 'index.html'))
  win.showInactive()
  const display = screen.getDisplayMatching(win.getBounds())
  const gpu = app.getGPUFeatureStatus().gpu_compositing
  console.log({ count, rounds, mixed, prefill, electron: process.versions.electron, hz: display.displayFrequency, scale: display.scaleFactor, gpu, size: win.getContentSize() })
  if (gpu !== 'enabled') throw Error(`GPU compositing is ${gpu}; cannot compare hardware timings`)
  // An occluded or sleeping window may stop delivering animation frames.
  async function sample(phase) {
    let timer
    try {
      return await Promise.race([
        wc.executeJavaScript(`window.sample('${phase}')`),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error(`${phase} stalled; keep the display on and the benchmark visible`)), 15000)
        })
      ])
    } finally { clearTimeout(timer) }
  }
  const memory = () => Math.round(app.getAppMetrics().find(m => m.pid === wc.getOSProcessId()).memory.workingSetSize / 1024)
  await wc.executeJavaScript('window.ready()')
  wc.debugger.attach('1.3')
  const footprint = async () => {
    const { nodes, documents } = await wc.debugger.sendCommand('Memory.getDOMCounters')
    const { usedSize } = await wc.debugger.sendCommand('Runtime.getHeapUsage')
    return { rendererMiB: memory(), heapMiB: Math.round(usedSize / 1048576), nodes, documents, pages }
  }
  console.log('start', await footprint())
  for (let round = 1; round <= rounds; ++round) {
    for (const phase of ['pan', 'zoom', 'focus']) {
      const stats = await sample(phase)
      if (app.getGPUFeatureStatus().gpu_compositing !== gpu) throw Error('GPU compositing changed during ' + phase)
      if (pages !== stats.browsers) throw Error(`Unexpected guest loads: ${pages}, expected ${stats.browsers}`)
      console.log(JSON.stringify({ round, phase, ...stats, ...await footprint() }))
    }
    // Take comparable live-heap samples between rounds, never during a gesture.
    if (round === rounds || round % 5 === 0) {
      await wc.debugger.sendCommand('HeapProfiler.collectGarbage')
      console.log('after GC', JSON.stringify({ round, ...await footprint() }))
    }
  }
  if (process.env.CANVAS_GROUPS === '1') {
    const bounds = await wc.executeJavaScript('window.beginGroup()')
    const pointer = (type, x, y) => wc.sendInputEvent({ type, x: Math.round(x), y: Math.round(y),
      button: 'left', clickCount: 1, modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [] })
    async function drag({ x, y, dx, dy }) {
      pointer('mouseDown', x, y)
      pointer('mouseMove', x + dx, y + dy)
      pointer('mouseUp', x + dx, y + dy)
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    await drag(bounds)
    const head = await wc.executeJavaScript('window.createGroup()')
    await drag(head)
    console.log('group check', await wc.executeJavaScript('window.checkGroup()'))
    if (pages !== (mixed ? Math.ceil((count - 1) / 20) : 0)) throw Error('Guest reloaded while grouping')
  }
  app.exit(0)
}
if (process.versions.electron) measure().catch(err => { console.error(err); require('electron').app.exit(1) })
else run().catch(err => { console.error(err); process.exitCode = 1 })
