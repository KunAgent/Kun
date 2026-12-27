'use strict'
// Run after build:canvas-app with node_modules/.bin/electron scripts/smoke-canvas-animation.cjs.
// Real Electron guest, packaged canvas, MCP SDK, local board store. Replace only the
// surrounding workbench and save dialog; keep all saved files inside a fresh temp dir.
const { app, BrowserWindow, protocol, session } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync, readFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { buildSync } = require('esbuild')
const directory = mkdtempSync(join(tmpdir(), 'kun-motion-'))
app.setPath('userData', join(directory, 'profile'))
app.setPath('sessionData', join(directory, 'session'))
protocol.registerSchemesAsPrivileged([{ scheme: 'kun-app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }])

async function run() {
  await app.whenReady()
  if (process.argv.includes('--codecs')) {
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
    protocol.handle('kun-app', () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }))
    await win.loadURL('kun-app://app-canvas/index.html')
    console.log(await win.webContents.executeJavaScript(`Promise.all(['avc1.42001f','vp09.00.31.08'].map(async codec => [codec,(await VideoEncoder.isConfigSupported({codec,width:1280,height:720,bitrate:1200000,framerate:24})).supported]))`))
    return
  }
  const bundle = join(directory, 'mcp.cjs')
  const preload = join(directory, 'shell.cjs')
  buildSync({ entryPoints: ['src/preload/app-sandbox-shell.ts'], outfile: preload, platform: 'node', bundle: true, external: ['electron'] })
  buildSync({
    stdin: { contents: `
      export * from './src/main/canvas-mcp/canvas-mcp-server'
      export * from './src/main/app-sandbox/app-sandbox-registry'
      export * from './src/main/app-sandbox/app-sandbox-protocol'
      export * from './src/main/app-sandbox/app-sandbox-service'
      export * from './src/shared/app-sandbox'
    `, resolveDir: process.cwd() },
    outfile: bundle, platform: 'node', bundle: true, format: 'cjs'
  })
  const {
    createCanvasMcpServer, CANVAS_RESOURCE_URI, AppSandboxRegistry, AppSandboxProtocols, AppSandboxService,
    APP_SANDBOX_MAX_MESSAGE_BYTES, APP_SANDBOX_INSTANCE_ARGUMENT, APP_SANDBOX_NONCE_ARGUMENT, APP_SANDBOX_CHANNELS
  } = require(bundle)
  const { AppBridge } = await import('@modelcontextprotocol/ext-apps/app-bridge')
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
  const options = { dataDir: join(directory, 'boards'), appDir: resolve('out/canvas-app'), fontsDir: resolve('src/renderer/public/excalidraw/fonts') }
  const server = createCanvasMcpServer(options)
  const client = new Client({ name: 'motion-smoke', version: '1' })
  const [a,b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  const created = await client.callTool({name: 'canvas_create', arguments: { title: '请求链路', elements: [
    {id:'client',type:'rectangle',x:16,y:60,width:135,height:70,label:{text:'客户端'},backgroundColor:'#c5dbff'},
    {id:'edge',type:'arrow',x:155,y:95,points:[[0,0],[90,0],[90,100],[210,100]],roughness:0},
    {id:'service',type:'rectangle',x:370,y:160,width:135,height:70,label:{text:'API 网关'},backgroundColor:'#aaf0d6'}
  ], animation: {particles: true, autoFocus: true, steps: ['client','edge','service'].map(id => ({targets:[id],durationMs:600}))} }})
  assert(!created.isError, JSON.stringify(created))
  const boardId = created.structuredContent.boardId
  // Load via the production scheme, relative asset resolver, CSP and shell preload.
  const registry = new AppSandboxRegistry()
  const protocols = new AppSandboxProtocols({
    registry,
    vendor: { isPackaged: false, appPath: process.cwd(), resourcesPath: '' },
    readMcpAppAsset: (record, path) => service.readMcpAppAsset(record, path),
    passthroughFetch: async () => { throw new Error('Unexpected network request') }
  })
  const service = new AppSandboxService({
    registry, protocols,
    sessionFromPartition: partition => session.fromPartition(partition),
    async runtimeRequest(path, method, body) {
      assert.equal(path, '/v1/mcp-apps/resource')
      assert.equal(method, 'POST')
      const { uri } = JSON.parse(body)
      return { ok: true, body: JSON.stringify(await client.readResource({ uri })) }
    }
  })
  const result = await service.createMcpApp(1, { threadId: 'smoke', serverId: 'kun_canvas', resourceUri: CANVAS_RESOURCE_URI })
  assert(result.ok, JSON.stringify(result))
  const { instanceId, partition, src } = result.instance
  const { nonce } = registry.get(instanceId)
  const win = new BrowserWindow({
    width: 510, height: 540, show: false,
    webPreferences: {
      sandbox: true, backgroundThrottling: false, partition, preload,
      additionalArguments: [APP_SANDBOX_INSTANCE_ARGUMENT + instanceId, APP_SANDBOX_NONCE_ARGUMENT + nonce]
    }
  })
  const transport = {
    async start() {},
    async send(message) { win.webContents.send(APP_SANDBOX_CHANNELS.hostMessage, { instanceId, message }) },
    async close() { this.onclose?.() }
  }
  win.webContents.on('ipc-message', (_event, channel, data) => {
    if (channel === APP_SANDBOX_CHANNELS.guestHello) {
      assert(registry.bindGuest(data.instanceId, data.nonce, win.webContents.id))
    } else if (channel === APP_SANDBOX_CHANNELS.guestMessage) {
      assert.equal(registry.findByGuest(win.webContents.id)?.instanceId, instanceId)
      assert.equal(data.instanceId, instanceId)
      assert(Buffer.byteLength(JSON.stringify(data.message)) <= APP_SANDBOX_MAX_MESSAGE_BYTES)
      transport.onmessage(data.message)
    }
  })
  const saved = new Set()
  const bridge = new AppBridge(null, { name: 'Kun', version: '1' }, { downloadFile: {}, serverTools: {} }, {
    hostContext: { theme: 'light', locale: 'zh', displayMode: 'fullscreen' }
  })
  bridge.oninitialized = () => bridge.sendToolResult(created)
  bridge.oncalltool = async params => {
    assert(['canvas_get', 'canvas_commit'].includes(params.name))
    assert.equal(params.arguments.boardId, boardId)
    return client.callTool(params)
  }
  bridge.ondownloadfile = async params => {
    const { mimeType, blob, uri } = params.contents[0].resource
    const format = { 'image/gif': 'gif', 'video/mp4': 'mp4', 'image/svg+xml': 'svg' }[mimeType]
    assert(format && uri.endsWith('.' + format))
    const name = saved.has(format) ? 'compact.' + format : 'demo.' + format
    writeFileSync(join(directory, name), Buffer.from(blob, 'base64'))
    saved.add(format)
    return {}
  }
  await bridge.connect(transport)
  await win.loadURL(src)
  const guest = win.webContents.mainFrame.frames[0]
  // Excalidraw declares CDN font fallbacks; CSP blocks them. Check embedded local fonts below.
  win.webContents.on('console-message', details => {
    if (details.level === 'error' && !details.message.startsWith("Loading the font 'https://esm.sh/")) console.warn(details.message.slice(0, 300))
  })
  const execute = code => guest.executeJavaScript(code)
  const wait = async condition => {
    for(let n=0;n<400;n++) {
      if (await execute(`Boolean(${condition})`)) return
      await new Promise(r=>setTimeout(r,100))
    }
    throw new Error(`Timeout: ${condition}: ${await execute('document.body.innerText.slice(0,350)')}`)
  }
  await wait('document.querySelector(".kc-present:not(:disabled)")')
  await execute('document.querySelector(".kc-present").click()')
  await wait('document.querySelector(".kc-player footer")')
  await execute(`for (const b of document.querySelectorAll('.kc-player button[aria-pressed=false]')) b.click()`)
  await wait('document.querySelector(".kc-frame animateMotion") && document.querySelector(".kc-frame animate[attributeName=viewBox]")')
  const seek = ms => execute(`(() => {
    const slider = document.querySelector('.kc-player input[type=range]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '${ms}')
    slider.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await seek(900)
  await wait('document.querySelector(".kc-player footer span").textContent.startsWith("0.9")')
  const sample = await execute(`(()=>{const svg=document.querySelector('.kc-frame svg'); const dot=svg.querySelector('animateMotion').parentNode;return [svg.viewBox.baseVal.width,svg.viewBox.animVal.width, getComputedStyle(dot).opacity, dot.getBoundingClientRect().x, document.body.scrollWidth<=innerWidth]})()`)
  console.log('Camera, particle, layout:', sample)
  assert(sample[1] < sample[0] && Number(sample[2]) > 0 && sample[3] > 0 && sample[4])
  const before = await client.callTool({name: 'canvas_get', arguments: {boardId}})
  for(const format of ['svg','gif','mp4']) {
    await execute(`(()=>{const menu=document.querySelector('.kc-export select');menu.value='${format}';menu.dispatchEvent(new Event('change',{bubbles:true}))})()`)
    if (format === 'gif') {
      // The first attempt is cancelled during encoding. Playback must resume without a download.
      await execute(`document.querySelector('.kc-player footer button:nth-child(2)').click()`)
      await wait('document.querySelector(".kc-frame svg").getCurrentTime() > 0.05')
      await execute(`document.querySelector('.kc-export button').click()`)
      await wait('document.querySelector(".kc-export progress")')
      const pausedAt = await execute(`document.querySelector('.kc-frame svg').getCurrentTime()`)
      await execute(`document.querySelector('.kc-export button').click()`)
      await wait('document.querySelector(".kc-export .kc-present")')
      assert(!saved.has(format), 'Cancelled GIF must not be saved')
      await wait(`document.querySelector('.kc-frame svg').getCurrentTime() > ${pausedAt + 0.05}`)
      await seek(900)
    }
    await execute(`document.querySelector('.kc-export button').click()`)
    await wait('document.querySelector(".kc-export .kc-present")')
    assert(saved.has(format), format + ': ' + await execute('document.querySelector(".kc-player").innerText'))
    const file=readFileSync(join(directory,'demo.'+format))
    assert(file.length>500)
    if (format === 'svg') {
      assert(file.includes('<animateMotion'))
      assert(file.includes('attributeName="viewBox"'))
      assert(file.includes('客户端') && file.includes('data:font'))
      assert(!file.includes('https://esm.sh/'))
    }
    if(format==='gif') assert.equal(file.toString('ascii',0,6),'GIF89a')
    if(format==='mp4') assert.equal(file.toString('ascii',4,8),'ftyp')
    console.log(format, file.length)
    assert(Math.abs(await execute(`document.querySelector('.kc-frame svg').getCurrentTime()`) - 0.9)<0.01)
  }
  // A successful compact export must restore the playing (not just paused) state too.
  await execute(`document.querySelector('.kc-export input[type=checkbox]').click()`)
  await execute(`document.querySelector('.kc-player footer button:nth-child(2)').click()`)
  await wait('document.querySelector(".kc-frame svg").getCurrentTime() > 0.05')
  await execute(`document.querySelector('.kc-export button').click()`)
  await wait('document.querySelector(".kc-export progress")')
  const frozen = await execute(`document.querySelector('.kc-frame svg').getCurrentTime()`)
  await wait('document.querySelector(".kc-export .kc-present")')
  assert(readFileSync(join(directory, 'compact.mp4')).length > 500)
  await wait(`document.querySelector('.kc-frame svg').getCurrentTime() > ${frozen + 0.05}`)
  console.log('Playback resumed after cancellation and compact MP4 export')
  await execute(`document.querySelector('header.kun-canvas-toolbar:not([inert]) button:last-child').click()`)
  await wait('!document.querySelector(".kc-player") && document.querySelector(".kun-canvas-stage:not([inert])")')
  const after = await client.callTool({name: 'canvas_get', arguments: {boardId}})
  assert.deepEqual(after.structuredContent.board, before.structuredContent.board, 'The board must not change during presentation')
  await bridge.close()
  await client.close()
  console.log('Output:', directory)
}
run().then(()=>app.exit(0), error=>{console.error(error);app.exit(1)})
