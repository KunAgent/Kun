/** node scripts/smoke-workspace-cleanup.cjs
 * Exercise the real Electron preload, storage IPC, desktop probe, task routes
 * and Git on a disposable profile. No running Kun instance or network needed. */
const { spawnSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { build } = require('esbuild')
const root = resolve(__dirname, '..')

async function smoke() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'kun-workspace-smoke-')))
  try {
    for (const dir of ['tmp', 'profile', 'data', 'recovery', 'project']) mkdirSync(join(home, dir))
    const bundle = (name, contents, stubs = {}) => build({
      stdin: { contents, resolveDir: root, loader: 'tsx' }, outfile: join(home, name), bundle: true, jsx: 'automatic',
      platform: name === 'ui.js' ? 'browser' : 'node', external: ['electron'], alias: { '@shared': join(root, 'src/shared') },
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [{ name: 'fixture', setup(api) {
        api.onResolve({ filter: /.*/ }, args => Object.hasOwn(stubs, args.path) ? { path: args.path, namespace: 'fixture' } : undefined)
        api.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: stubs[args.path] }))
      } }]
    })
    writeFileSync(join(home, 'index.html'), '<!doctype html><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"><div id="root"></div><script src="ui.js"></script>')
    await bundle('preload.cjs', `
      import { ipcRenderer, contextBridge } from 'electron'
      import { createStorageCleanupApi } from './src/preload/storage-cleanup-api'
      contextBridge.exposeInMainWorld('api', createStorageCleanupApi())
      contextBridge.exposeInMainWorld('report', (result) => ipcRenderer.invoke('fixture:report', result))
    `)
    await bundle('ui.js', `
      import { createRoot } from 'react-dom/client'
      import { WorkspaceCleanupCard } from './src/renderer/src/components/settings-workspace-cleanup'
      import messages from './src/renderer/src/locales/en/settings/storage-cleanup.json'
      const t = (key, args) => messages[key]?.replace(/{{(\\w+)}}/g, (_, k) => args[k]) ?? key
      const wait = async test => {
        for (let i = 0; i < 400; i++) {
          const value = test()
          if (value) return value
          await new Promise(resolve => setTimeout(resolve, 50))
        }
        throw Error('Expected control not found: ' + document.body.innerText.slice(-450))
      }
      const click = async key => (await wait(() => Array.from(document.querySelectorAll('button')).find(b =>
        !b.disabled && b.textContent === messages[key]))).click()
      const check = (ok, message) => { if (!ok) throw Error(message) }
      async function run() {
        const api = window.api
        api.onWorkspaceProbe(() => ({ threadIds: [], paths: [], workspaceIds: [] }))
        await api.updateConfig({worktreeLimits: {maxWorktrees: 3, minFreeGiB: 1}})
        check((await api.getStatus()).worktreeLimits.maxWorktrees === 3, 'limit was not persisted')
        createRoot(document.querySelector('#root')).render(<WorkspaceCleanupCard t={t} api={api} busy={false} onRun={() => {}} onSaved={() => {}} />)
        await click('workspaceCleanupConfigure')
        await click('storageCleanupPreview')
        const selectCache = async () => {
          const label = await wait(() => Array.from(document.querySelectorAll('label')).find(l => l.textContent.includes(messages.workspaceWhy_cache)))
          const box = label.querySelector('input')
          check(box && !box.checked, 'cache should be manual')
          box.click()
          await click('workspaceRunNow')
          await click('workspaceConfirmOnce')
          await wait(() => document.body.innerText.includes(messages.workspaceCleanupRule_unchanged) && document.body.innerText.includes(messages.workspaceOutcome_completed))
          await wait(() => Array.from(document.querySelectorAll('li')).some(l => l.textContent.includes(messages.workspaceCleanupRule_unchanged)))
        }
        await selectCache()
        const { runs } = (await api.getStatus()).trash
        check(runs.length === 1 && !runs[0].protected, 'unexpected quarantine result')
        await window.report('interrupt')
        const [held] = (await api.getStatus()).trash.runs
        check(held.protected, 'pending item not protected')
        await api.emptyTrash()
        check((await api.restoreTrashRun(held.runId)).restored === 1, 'pending entry could not be recovered')
        await click('workspaceRecheck')
        await selectCache()
        await click('workspaceRunNow')
        await click('workspaceConfirmOnce')
        await wait(() => document.body.innerText.includes(messages.storageCleanupReviewEmpty))
        const [orphan] = (await api.getStatus()).trash.runs
        check((await api.restoreTrashRun(orphan.runId)).kept === 1, 'restored into missing worktree')
        check((await api.restoreTrashRun(orphan.runId, true)).restored === 1, 'failed alternate recovery')
        const history = await api.history()
        check(history.length === 3 && history[0].workspaces === 1 && history[0].actualBytes >= 0, 'missing measured history')
        await window.report('success')
      }
      run().catch(error => window.report(String(error.stack || error)))
    `, {
      '../agent/registry': 'export const getProvider = () => ({})',
      '../store/review-store': 'export const publishTaskWorkspaceRecord = () => {}'
    })
    await bundle('main.cjs', `
      import assert from 'node:assert/strict'
      import { join } from 'node:path'
      import { homedir, tmpdir } from 'node:os'
      import { lstat, mkdir, readFile, readdir, rename, utimes, writeFile } from 'node:fs/promises'
      import { app, dialog, BrowserWindow, ipcMain } from 'electron'
      import { registerAppStorageCleanupIpcHandlers } from './src/main/ipc/register-app-storage-cleanup-ipc-handlers'
      import { Router } from './kun/src/server/router'
      import { registerTaskWorkspaceRoutes } from './kun/src/server/routes/register-task-workspace-routes'
      import { TaskWorkspaceStore } from './kun/src/workspace-tasks/task-workspace-store'
      import { TaskWorkspaceService } from './kun/src/workspace-tasks/task-workspace-service'
      import { createWorktreeLifecycle } from './kun/src/workspace-tasks/worktree-lifecycle'
      import { workspaceGit, workspaceCommitGit, assertWorkspaceWriteFence, withWorkspaceWriteCommit } from './kun/src/workspace-tasks/workspace-git'
      const fail = error => { console.error(error); app.exit(1) }
      process.on('unhandledRejection', fail)
      process.on('uncaughtException', fail)
      app.setPath('userData', join(__dirname, 'profile'))
      app.disableHardwareAcceleration()
      setTimeout(() => fail('Timed out'), 60000)
      app.whenReady().then(async () => {
        assert.equal(homedir(), __dirname)
        assert.equal(tmpdir(), join(__dirname, 'tmp'))
        const repo = join(__dirname, 'project')
        const git = args => workspaceGit(repo, args)
        await git(['init', '-b', 'main'])
        await writeFile(join(repo, 'a.py'), 'pass')
        await writeFile(join(repo, '.gitignore'), '__pycache__/\\n')
        await git(['add', '.'])
        await git(['-c','user.email=fixture@example.test','-c','user.name=Fixture','commit','--no-gpg-sign','-m','fixture'])
        const store = new TaskWorkspaceStore({ dataDir: join(__dirname, 'data'), flushDelayMs: 1 })
        await store.load()
        const old = new Date(Date.now() - 14 * 86400000)
        let time = old.toISOString()
        const service = new TaskWorkspaceService({ store, pressureOnly: true, nowIso: () => time,
          lifecycle: createWorktreeLifecycle({git:workspaceGit, commitGit:workspaceCommitGit, fence:assertWorkspaceWriteFence, withCommit:withWorkspaceWriteCommit}) })
        const { workspaceId: id } = service.create({ownerThreadId:'test', unitId:'worker', sourceRoot:repo, isolation:'worktree', startFrom:{kind:'current-head'}})
        while (['creating','setting-up'].includes(service.get(id).state)) await new Promise(resolve => setTimeout(resolve, 30))
        const record = service.get(id)
        assert.equal(record.state, 'ready', record.lastError)
        const {path, branch} = record
        await service.registerAdeOwnership(id, {kind:'worker', ownerId:'worker'})
        service.setReclaimOccupancyProbe(() => 'idle')
        const cache = join(path, '__pycache__'), name = 'a.cpython-311.pyc'
        const content = Buffer.from([167,13,13,10,...Array(12).fill(0),227])
        await mkdir(cache)
        await writeFile(join(cache, name), content)
        await utimes(join(cache, name), old, old)
        await utimes(cache, old, old)
        await service.recordReclaimClosureEvidence(id)
        await service.noteReclaimClosure(id)
        time = new Date().toISOString()
        const router = new Router()
        registerTaskWorkspaceRoutes(router, { taskWorkspaces:service, runtimeToken:'fixture', insecure:false })
        const baseUrl = 'http://127.0.0.1'
        const request = async (path, method, body) => {
          const route = router.match(method, path)
          const result = await route.handler(new Request(baseUrl + path, {method, body, headers:{authorization:'Bearer fixture','content-type':'application/json'}}), {params:route.params})
          return {...result, ok: result.status === 200}
        }
        const window = new BrowserWindow({show:false, webPreferences:{preload: join(__dirname,'preload.cjs'), sandbox:true, contextIsolation:true}})
        window.webContents.on('render-process-gone', (_, info) => fail(info.reason))
        window.webContents.on('console-message', (_, details) => { if (details.level === 'error') console.error(details.message) })
        registerAppStorageCleanupIpcHandlers({ getMainWindow:()=>window, workspaceCleanupIdle:()=>true, store:{load:async()=>({})},
          assertRendererRuntimeReady:()=>{}, acquireRuntimeRequestLease:async()=>({baseUrl,request}) })
        const recovery = join(__dirname, 'recovery')
        dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[recovery] })
        ipcMain.handle('fixture:report', async (_, result) => {
          try {
            if (result === 'interrupt') {
              const trash = join(__dirname,'.kun','trash','storage-cleanup')
              const dir = join(trash, (await readdir(trash))[0])
              await rename(join(dir,'manifest.json'), join(dir,'manifest.pending'))
              return
            }
            assert.equal(result, 'success', result)
            await assert.rejects(lstat(path), {code:'ENOENT'})
            assert.deepEqual(await readFile(join(recovery,'recovered-__pycache__',name)), content)
            assert.equal((await git(['rev-parse',branch])).trim(), record.baseRevision)
            assert.equal(await readFile(join(repo, 'a.py'), 'utf8'), 'pass')
            await store.flush()
            console.log('PASS Electron ' + process.versions.electron + ': React → preload → IPC → task routes → Git; pending recovery; fresh review; branch retained; alternate restore; measured history')
            app.exit(0)
          } catch (error) { fail(error) }
        })
        await window.loadFile(join(__dirname,'index.html'))
      }).catch(fail)
    `, {
      '../main-window': 'export const trustedWorkbenchRendererUrl = () => require("node:url").pathToFileURL(__dirname + "/index.html").href',
      '../kun-process': 'export const resolveKunDataDir = () => __dirname + "/data"',
      '../../shared/app-settings': 'export const resolveKunRuntimeSettings = () => ({}); export const getKunRuntimeSettings = () => ({})',
      '../main-tray': 'export const revealMainWindow = () => {}', '../app-icon': 'export const notificationIconOptions = () => ({})',
      '../main-app-context': 'export const appIcon = undefined', '../services/workspace-service': 'export const expandHomePath = () => {}; export const resolveOpenTargetPath = () => {}',
      '../window-mini-mode': 'export const toggleMiniWindowMode = () => {}; export const isMiniWindowMode = () => false',
      './app-ipc-schemas': 'export const workspaceFileSaveAsPayloadSchema = {}'
    })
    const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: join(home, 'tmp'), TEMP: join(home, 'tmp'), TMP: join(home, 'tmp'),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, '.gitconfig') }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawnSync(require('electron'), ['--user-data-dir=' + join(home, 'profile'), join(home, 'main.cjs')],
      { env, cwd: home, stdio: 'inherit', timeout: 90000 })
    if (child.error) throw child.error
    if (child.status !== 0) throw Error('Electron smoke failed: ' + (child.signal || child.status))
  } finally { rmSync(home, { recursive: true, force: true }) }
}
smoke().catch(error => { console.error(error); process.exitCode = 1 })
