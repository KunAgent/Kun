import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { connect } from './pipe.mjs'

const [role, directory] = process.argv.slice(2)
const server = createServer(async (req, res) => {
  const file = req.url.slice(1)
  if (!['index.html', 'capture.js', 'viewer.js', 'viewer.css'].includes(file)) return res.writeHead(404).end()
  res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8')
  res.end(await readFile(join(directory, role, file)))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--disable-background-timer-throttling']
})
const context = await browser.newContext({ permissions: ['camera'] })
const page = await context.newPage()
page.on('pageerror', error => console.error(role, error.message.slice(0, 160)))
const send = connect(process.stdin, process.stdout, async (method, ...args) => {
  if (method === 'load') return page.goto('http://127.0.0.1:' + server.address().port + '/index.html').then(() => true)
  if (method === 'state') return page.evaluate(() => ({
    mode: document.getElementById('mode').textContent, stats: document.getElementById('stream-stats').textContent,
    ready: !document.getElementById('control').disabled, frames: document.getElementById('video').getVideoPlaybackQuality().totalVideoFrames,
    control: document.getElementById('control').getAttribute('aria-pressed') === 'true',
    track: document.getElementById('video').srcObject?.getVideoTracks()[0]?.id
  }))
  if (method === 'click') return page.evaluate(id => document.getElementById(id).click(), args[0])
  if (method === 'move') return page.evaluate(() => {
    const video = document.getElementById('video'), rect = video.getBoundingClientRect()
    video.dispatchEvent(new PointerEvent('pointermove', { clientX:rect.x + rect.width/2, clientY:rect.y + rect.height/2 }))
  })
  if (method === 'deliver') return page.evaluate(value => window.receive(value), args[0])
  throw Error('unknown fixture operation')
})
process.stdin.on('end', async () => { await browser.close(); server.close() })
await page.exposeFunction('signal', send)
await page.addInitScript(role => {
  if (role === 'capture') {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 1280; canvas.height = 720
      const ctx = canvas.getContext('2d')
      let frame = 0
      setInterval(() => { ctx.fillStyle = 'hsl(' + (frame++ % 360) + ' 80% 40%)'; ctx.fillRect(0,0,1280,720) }, 50)
      return canvas.captureStream(20)
    }
    window.kunDesktopCapture = {
      onCommand: handler => { window.receive = handler }, event: value => window.signal('event', value),
      reply: value => window.signal('reply', value)
    }
  } else {
    window.kunComputerViewer = {
      configuration: async () => ({ hostId:'host', name:'Network fixture', gameSupported:false }), ready() {},
      onEvent: handler => { window.receive = handler }, heartbeat: () => window.receive({type:'lease',validForMs:1500}),
      invoke: (method, params) => window.signal('invoke', method, params), ice: () => window.signal('ice')
    }
  }
},role)
await send('ready')
