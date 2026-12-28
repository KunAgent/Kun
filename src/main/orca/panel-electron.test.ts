import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

// Real sandbox, renderer and utility process; no Kun profile or installed plugin.
it.runIf(process.env.KUN_ORCA_ELECTRON_TEST === '1')('isolates HTML and exchanges Orca requests and posts with a worker', async () => {
  const electron: string = createRequire(import.meta.url)('electron')
  const dir = await mkdtemp(join(tmpdir(), 'orca-panel-test-'))
  try {
    const main = join(dir, 'index.cjs')
    await writeFile(join(dir, 'fixture.mjs'), `
      export default function activate(api) {
        api.panels.handle('echo', (input, { panel }) => ({ input, id: panel.id }))
        api.commands.register('publish', () => {
          api.panels.post('update', 'foreign', { panel: 'other' })
          api.panels.post('update', 'target', { panel: 'fixture' })
          api.panels.post('update', 'broadcast')
        })
      }
    `)
    await build({
      platform: 'node', bundle: true, format: 'cjs', minify: true, external: ['electron'], outfile: main,
      stdin: { resolveDir: process.cwd(), contents: String.raw`
        import { app, BrowserWindow, protocol } from 'electron'
        import assert from 'node:assert/strict'
        import { setTimeout as wait } from 'node:timers/promises'
        import { createServer } from 'node:http'
        import { registerAppSchemes } from './src/main/privileged-schemes'
        import { openOrcaPanel } from './src/main/orca/panel'
        import { startOrcaWorker } from './src/main/orca/worker'
        registerAppSchemes(protocol)
        app.dock?.hide()
        // Keep the fixture alive for assertions after destroying the last window.
        app.on('window-all-closed', () => {})
        app.on('web-contents-created', (_, wc) => {
          wc.on('preload-error', (_, path, error) => console.error(path, error))
          wc.on('console-message', e => console.log(e.message))
        })
        app.whenReady().then(async () => {
          const parent = new BrowserWindow({ show: false })
          const calls = []
          let panel, closed = 0, connections = 0
          const server = createServer((req, res) => res.end('forbidden'))
          server.on('connection', () => connections++)
          await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
          const remote = 'http://127.0.0.1:' + server.address().port
          const worker = await startOrcaWorker({ root: __dirname, main: 'fixture.mjs', id: 'test',
            request: async (method, args) => {
              assert.equal(method, 'panel.post')
              panel.post(args[0])
            }, onExit: error => { if (error) console.error(error) }
          })
          const options = { parent, id: 'fixture', title: 'Orca test', entry: '界 面/index.html',
            files: new Map([
              ['界 面/index.html', Buffer.from('<!doctype html><script>window.boot=orca.plugin.request("echo",{x:7})</script>' +
                '<link rel="stylesheet" href="style.css"><script type="module" src="./app.js?v=1"></script>')],
              ['界 面/style.css', Buffer.from('body { color: rgb(1, 2, 3) }')],
              ['界 面/app.js', Buffer.from('window.received=[]; window.sub=orca.plugin.on("update", v=>received.push(v))')],
              ['data.json', Buffer.from('{"value":5}')]
            ]), onClose: () => closed++,
            request: async (method, args) => {
              calls.push([method, args])
              if (method === 'plugin.request') {
                if (args[0].name === 'slow') await wait(200)
                return { output: await worker.message('fixture', args[0]) }
              }
              if (method === 'settings.get') return { settings: { ok: false } }
              if (method === 'storage.keys') return { keys: ['key'] }
              if (method === 'secrets.get') return { value: 'fixture' }
            }
          }
          panel = await openOrcaPanel(options)
          const [child] = parent.getChildWindows()
          const wc = child.webContents
          const evaluate = s => wc.executeJavaScript(s)
          const initial = wc.getURL()
          const session = wc.session
          assert(!session.isPersistent())
          assert.notEqual(session, parent.webContents.session)
          assert.deepEqual(await evaluate('boot'), { input: {x:7}, id:'fixture' })
          assert.deepEqual(calls, [['plugin.request', [{ name:'echo', input:{x:7} }]]])
          assert.equal(await evaluate('getComputedStyle(document.body).color'), 'rgb(1, 2, 3)')
          assert.deepEqual(await evaluate('fetch("../data.json").then(r=>r.json())'), { value:5 })
          assert.equal(await evaluate('[typeof require,typeof process,typeof ipcRenderer,typeof RTCPeerConnection].join()'),
            'undefined,undefined,undefined,undefined')
          assert(await evaluate('parent===window && top===window && opener===null && Object.isFrozen(orca.plugin) && Object.isFrozen(orca)'))
          assert(await evaluate('orca.host.has("plugin.request") && !orca.host.has("shell.openExternal")'))
          assert.deepEqual(await evaluate('Promise.all([orca.host.call("shell.openExternal").catch(e=>e.code),'+
            'orca.plugin.request("invalid name").catch(e=>e.code),orca.plugin.request("echo",1,{signal:AbortSignal.abort()}).catch(e=>e.code)])'),
            ['unknown_method','invalid_params','cancelled'])
          assert.equal(calls.length, 1)
          assert.deepEqual(await evaluate('Promise.all([orca.settings.get("ok"),orca.storage.get("x"),orca.storage.keys(),orca.secrets.get("s")])'),
            [false,null,['key'],'fixture'])
          assert.equal(await evaluate('orca.plugin.request("slow", 1, {timeoutMs:5}).catch(e=>e.code)'), 'timeout')
          await worker.command('publish')
          for (let i=0; i<100 && await evaluate('received.length')<2; ++i) await wait(20)
          assert.deepEqual(await evaluate('received'), ['target','broadcast'])
          await evaluate('sub.dispose();window.changes=[];orca.storage.onDidChange(p=>changes.push(p.key));orca.on("workspace.changed",p=>changes.push(p));void 0')
          panel.post({ event:'update', payload:'late' })
          panel.post({ kind:'changed', area:'storage', key:'item' })
          panel.post({ kind:'event', event:'workspace.changed', payload:'workspace' })
          await wait(50)
          assert.deepEqual(await evaluate('changes'), ['item','workspace'])
          assert.deepEqual(await evaluate('received'), ['target','broadcast'])
          assert.equal(await evaluate('Notification.requestPermission()'), 'denied')
          assert(await evaluate('window.open("'+remote+'")===null'))
          assert(await evaluate('fetch("'+remote+'").then(()=>false,()=>true)'))
          assert(await evaluate('fetch("file:///denied").then(()=>false,()=>true)'))
          await evaluate('location.href="'+remote+'";void 0')
          await wait(100)
          assert.equal(connections, 0)
          assert.equal(wc.getURL(), initial)
          assert.equal(parent.getChildWindows().length, 1)
          panel.close(); panel.close(); panel.post({event:'update'})
          assert.equal(closed, 1)
          assert(child.isDestroyed())
          assert(!session.protocol.isProtocolHandled('kun-app'))
          panel = await openOrcaPanel(options)
          const [next] = parent.getChildWindows()
          assert.notEqual(next.webContents.session, session)
          assert.notEqual(next.webContents.getURL(), initial)
          parent.destroy()
          await wait(100)
          assert(next.isDestroyed())
          assert.equal(closed, 2)
          await worker.stop()
          server.close()
          console.log('ORCA_PANEL_OK')
          app.exit(0)
        }).catch(error => { console.error(error); app.exit(1) })
      ` }
    })
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const { stdout } = await promisify(execFile)(electron, [main, '--user-data-dir=' + join(dir, 'profile')], {
      env, timeout: 25000, killSignal: 'SIGKILL'
    })
    expect(stdout).toContain('ORCA_PANEL_OK')
  } finally { await rm(dir, { recursive: true, force: true }) }
}, 30000)
