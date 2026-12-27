'use strict'
// Bundled into the temporary app by smoke-kundive-panel.cjs. No other app is opened or inspected.
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { setTimeout: delay } = require('node:timers/promises')
const { app, BrowserWindow, systemPreferences, shell, globalShortcut } = require('electron')
const settingsLinks = []
shell.openExternal = async url => { settingsLinks.push(url) }
const background = app.commandLine.hasSwitch('kundive-background-test')
if (background) app.on('browser-window-created', (_, win) => {
  // Never activate the test app. Keep real isFocused(), visibility and IPC.
  win.setFocusable(false)
  win.setOpacity(0)
  win.setIgnoreMouseEvents(true)
  win.show = () => win.showInactive()
  win.focus = () => {}
})
const { PassThrough } = require('node:stream')
const { EventEmitter } = require('node:events')
const cp = require('node:child_process')
const originalSpawn = cp.spawn
const children = []
// Exercise the built renderer and preload with synthetic hypotheses. Never let
// this fixture launch the recording mode or ask macOS for consent.
const speech = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} })
const dictationCommands = []
const reply = event => speech.stdout.write(JSON.stringify(event) + '\n')
speech.stdin.on('data', data => {
  dictationCommands.push(data.toString())
  if (data.toString() === 'start\n') {
    reply({ type: 'ready' })
    reply({ type: 'partial', text: '把标题' })
  }
  if (data.toString() === 'finish\n') reply({ type: 'final', text: '把标题改成周报' })
})
const access = systemPreferences.getMediaAccessStatus.bind(systemPreferences)
systemPreferences.getMediaAccessStatus = kind => kind === 'microphone' ? 'granted' : access(kind)
systemPreferences.askForMediaAccess = () => { throw new Error('Unexpected permission prompt') }
cp.spawn = (file, ...rest) => {
  assert.equal(file, join(process.resourcesPath, 'native/kundive-helper'))
  if (rest[0].length) {
    assert.deepEqual(rest[0], ['--dictate', 'zh'])
    setImmediate(() => reply({ type: 'authorized' }))
    return speech
  }
  const child = originalSpawn(file, ...rest)
  children.push(child)
  return child
}
const { registerKundive } = require('../../src/main/kundive/host')
const { CallGuard } = require('../../src/main/kundive/call-guard')
const { KUNDIVE_STOP_KEY } = require('../../src/shared/kundive')
const { mergeKunLabSettings } = require('../../src/shared/app-settings-kun-merge')
const { isProtectedWindowContents } = require('../../src/main/protected-window-contents')

async function until(predicate, description) {
  const deadline = Date.now() + 6000
  do {
    if (await predicate()) return
    await delay(50)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${description}`)
}
const stopped = child => child.exitCode !== null || child.signalCode !== null
const models = ['one', 'two'].map(id => ({ id, accountId: `account-${id}`, name: `Fixture ${id}`, models: ['writer'],
  kind: 'http', authType: 'none', endpointFormat: 'chat_completions', configured: true, credentialStatus: 'not-required', useProxy: false }))
const lease = { baseUrl: 'http://127.0.0.1:9231', runtimeToken: 'local-test-only' }
let unexpected = 0
// Synthetic catalog only. Do not contact any server (even localhost).
globalThis.fetch = async (url, init) => {
  if (url !== `${lease.baseUrl}/v1/model-connections` || init.method !== 'GET' || init.headers.Authorization !== `Bearer ${lease.runtimeToken}`) {
    unexpected++
    throw new Error('Unexpected request')
  }
  return Response.json({ schemaVersion: 1, proxyRoutingVersion: 1, revision: 3, metadataRevision: 1, providers: models })
}

async function checkAsrSetup(run) {
  // Use the same synthetic, text-only catalog and window as the focus check.
  // Stop short of starting a call: a background panel must never record audio.
  const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const mic = '.live-consent label:last-of-type input'
  const start = '.live-consent .primary'
  await until(() => run('!!document.querySelector(".live-entry")'), 'Live entry')
  await click('.live-entry')
  await until(() => run('!!document.querySelector(".live-consent:disabled")'), 'ASR setup without a Live account')
  assert.equal(await run('document.querySelector(".desktop-scope [aria-pressed=true]").textContent'), 'ASR')
  assert(await run('document.querySelector(".sharing").innerText.includes("account-two / writer")'))
  await click('.setup-windows')
  await until(() => run('document.querySelector(".setup-candidates button")?.textContent.includes("Notebook")'), 'ASR target')
  await click('.setup-candidates button')
  await click('.scope .link')
  await until(() => run('!!document.querySelector(".scope input:enabled")'), 'ASR controls permission')
  assert(await run(`document.querySelector('${mic}').disabled`))
  await click('.scope input')
  assert(await run(`!document.querySelector('${mic}').checked && document.querySelector('${start}').disabled`))
  const backgroundBox = '.live-consent label:nth-last-of-type(2) input'
  assert(await run(`!document.querySelector('${backgroundBox}').checked && document.querySelector('${backgroundBox}').parentElement.textContent.includes('F8')`))
  await click(backgroundBox)
  assert(await run(`document.querySelector('${backgroundBox}').checked && document.querySelector('${start}').disabled`))
  await click(mic)
  assert(await run(`!document.querySelector('${start}').disabled`))
  await click('.desktop-scope button:first-child')
  await until(() => run('!document.querySelector(".live-consent")'), 'WebRTC without an account')
  await click('.desktop-scope button:last-child')
  await until(() => run('!!document.querySelector(".live-consent:disabled")'), 'fresh ASR grant')
  assert(await run(`!document.querySelector('${mic}').checked && !document.querySelector('${backgroundBox}').checked && !document.querySelector('.setup-windows bdi')`))
  await click('header button:first-child')
  await until(() => run('!!document.querySelector(".composer textarea")'), 'leave ASR setup')
  console.log('PASS: ASR default, ordinary model, separate target and mic consent, reset on channel switch')
}

async function rejectBackgroundDrive(panel, run) {
  // Supply a valid target so an unknown handle cannot mask a focus regression.
  // No window enumeration or permission requests reach a real process.
  assert.equal(panel.isFocused(), false)
  const spawn = cp.spawn, trust = systemPreferences.isTrustedAccessibilityClient
  const worker = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} })
  const responses = {
    ping: { version: 2 }, permissions: { accessibility: true, input: false, screen: false },
    windows: [{ id: 7, app: 'Fixture', title: 'Notebook' }]
  }
  const commands = []
  worker.stdin.on('data', bytes => {
    const { id, op } = JSON.parse(bytes)
    commands.push(op)
    assert.ok(Object.hasOwn(responses, op))
    worker.stdout.write(JSON.stringify({ id, ok: true, result: responses[op] }) + '\n')
  })
  cp.spawn = (_file, args) => { assert.deepEqual(args, []); return worker }
  systemPreferences.isTrustedAccessibilityClient = prompt => prompt === false
  try {
    const [target] = await run('window.kundivePanel.windows()')
    assert.equal(target.title, 'Notebook')
    const { selection, revision } = await run('window.kundivePanel.config()')
    const input = { windowId: target.id, mode: 'guide', controls: true, image: false, language: 'zh', selection, revision }
    await assert.rejects(run(`window.kundivePanel.startDrive(${JSON.stringify(input)})`), /kundive: unavailable/)
    await assert.rejects(run(`window.kundivePanel.startDrive(${JSON.stringify({ ...input, asrLive: { microphone: true, speak: true } })})`), /kundive: unavailable/)
    assert.deepEqual(commands.filter(op => op !== 'ping'), ['permissions', 'windows'])
    assert.equal(panel.isFocused(), false)
    console.log('PASS: unfocused Drive and ASR rejected before microphone or observation with a valid fixture target')
    await checkAsrSetup(run)
    assert.equal(panel.isFocused(), false)
    assert.deepEqual(commands.filter(op => op !== 'ping'), ['permissions', 'windows', 'permissions', 'windows', 'permissions'])
  } finally {
    await run('window.kundivePanel.stop()')
    cp.spawn = spawn
    systemPreferences.isTrustedAccessibilityClient = trust
  }
}

async function checkDriveHud(panel, run) {
  const drive = { ready: true, speaking: false, partial: '', instruction: '', revision: 0, tentative: false }
  async function present(phase, patch, ready, extra = {}) {
    panel.webContents.send('kundive:state', { phase, step: 1, drive: { ...drive, ...patch }, ...extra })
    await until(() => run(`innerWidth === 440 && innerHeight === 438 && !!document.querySelector('.drive-hud') && (${ready})`), 'Drive ' + phase)
    assert(await run(`Array.from(document.querySelectorAll('.drive-hud, .drive-hud header button, .drive-hud footer')).every(el => {
      const box = el.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight && el.scrollWidth <= el.clientWidth + 1
    })`), 'Drive controls fit inside the HUD')
  }
  await present('listening', { ready: false }, 'document.querySelector(".drive-hud header button").disabled')
  await present('listening', { speaking: true, partial: '把标题' },
    'document.querySelector(".drive-mic").dataset.speaking === "true" && document.querySelector(".drive-transcript").textContent === "把标题"')
  const tentative = { speaking: true, partial: '把标题改成日报，不对', instruction: '把标题改成日报', revision: 1, tentative: true }
  await present('planning', tentative, 'document.querySelector(".drive-instruction small")?.textContent === "初步识别"')
  assert.equal(await run('document.querySelector(".drive-transcript").textContent'), tentative.partial)
  assert.equal(await run('document.querySelector(".drive-instruction bdi").textContent'), tentative.instruction)
  await present('approval', tentative, 'document.querySelector(".approval .primary")?.disabled',
    { approvalId: 'fixture-only', script: { position: 1, total: 2 }, expiresAt: Date.now() + 30_000, action: { kind: 'setText', label: '标题', text: '日报' } })
  assert.equal(await run('document.querySelector(".approval .step-number").textContent'), '1/2')
  const confirmed = { instruction: '把标题改成周报', revision: 2, frameCount: 12, taskCount: 3 }
  await present('paused', confirmed, '!!document.querySelector(".paused") && document.querySelector(".drive-hud header button").disabled',
    { code: 'takeover' })
  assert.equal(await run('document.querySelector(".drive-transcript").textContent'), confirmed.instruction)
  assert(await run('document.querySelector(".drive-context").textContent.includes("截图 12 · 可切回任务 3")'))
  assert(await run('document.querySelector(".drive-hud footer").textContent.includes("接管")'))
  await present('planning', tentative, '!!document.querySelector(".drive-instruction")')
  await run('document.querySelector(".drive-hud header .danger").click()')
  await until(() => run('!document.querySelector(".drive-hud") && document.querySelector(".composer textarea")?.value === "把标题改成周报"'), 'Drive exit restores only confirmed words')
  assert(await run('document.querySelector(".setup-confirm .primary").disabled'))
  console.log('PASS: Drive HUD, live words, provisional instruction, disabled approval, pause and stop')
}

async function test() {
  assert(app.isPackaged, 'This test requires the packaged resources path')
  // Exercise the real Electron registry without injecting any OS input.
  const guard = new CallGuard()
  try {
    guard.arm(() => guard.release())
    assert(!guard.active)
    guard.started()
    assert(guard.active && globalShortcut.isRegistered(KUNDIVE_STOP_KEY))
    assert.throws(() => new CallGuard().arm(() => {}), /shortcut/)
    assert(guard.active)
  } finally { guard.release() }
  assert(!globalShortcut.isRegistered(KUNDIVE_STOP_KEY))
  console.log('PASS: packaged emergency shortcut registered, duplicate denied and released')
  const out = join(app.getAppPath(), 'out')
  const entry = pathToFileURL(join(out, 'renderer/fixture.html')).href
  const errors = []
  require('electron').ipcMain.on('extension:content-script:bootstrap', event => { event.returnValue = null })
  await import('../../src/main/kundive/panel')
  app.on('web-contents-created', (_, contents) => {
    contents.on('preload-error', (_event, _name, error) => errors.push(error.message))
    contents.on('console-message', details => {
      if (details.level === 'error') errors.push(details.message.slice(0, 160))
    })
  })
  const owner = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true,
    preload: join(out, 'preload/index.cjs'), additionalArguments: [`--kundive-workbench=${encodeURIComponent(entry)}`] } })
  const settings = { locale: 'zh', agents: { kun: { lab: mergeKunLabSettings(), speechToText: { enabled: false } } } }
  const kun = settings.agents.kun
  const revoke = registerKundive({ workbench: () => owner, entry: () => entry, load: async () => settings,
    acquire: async () => lease, project: async s => s, save: async (selection, guard) => {
      guard(settings)
      kun.lab = mergeKunLabSettings(kun.lab, { kundive: selection })
      return settings
    } })
  const workbench = code => owner.webContents.executeJavaScript(code)
  const open = () => workbench('window.kundiveLauncher.open()')
  const getPanel = () => BrowserWindow.getAllWindows().find(w => w !== owner)
  try {
    await owner.loadURL(entry)
    assert.equal(await workbench('typeof window.kundiveLauncher?.open'), 'function')
    assert.equal(await workbench('typeof window.kundivePanel'), 'undefined')
    await open()
    const panel = getPanel()
    assert(panel && isProtectedWindowContents(panel.webContents))
    if (background) assert(!panel.isFocused())
    assert.equal(panel.isVisible(), true)
    assert.notEqual(panel.webContents.session, owner.webContents.session)
    const run = code => panel.webContents.executeJavaScript(code)
    // Catch even a rejected auto-submit before it can reach a planner or target.
    let starts = 0
    panel.webContents.ipc.removeHandler('kundive:start')
    panel.webContents.ipc.handle('kundive:start', () => {
      starts++
      throw new Error('Unexpected task submission')
    })
    await until(() => run('!!document.querySelector(".dive-open") && innerWidth === 320 && innerHeight === 88'), 'compact control bar')
    assert(await run('document.querySelector(".dive-bar").offsetHeight === 42'))
    await until(() => run('document.querySelector(".dive-record")?.title.includes("macOS")'), 'system voice ready')
    await run('window.kundivePanel.annotate({shape:"text",text:"KunDive 标注 👩‍💻",position:"right"})')
    const overlay = BrowserWindow.getAllWindows().find(w => w !== owner && w !== panel)
    assert(overlay?.isVisible() && !overlay.isFocused() && isProtectedWindowContents(overlay.webContents))
    assert(decodeURIComponent(overlay.webContents.getURL()).includes('👩‍💻</span>'))
    await run('window.kundivePanel.annotate({shape:"clear"})')
    assert(overlay.isDestroyed())
    console.log('PASS: isolated, non-activating caption window opens and clears')
    if (panel.isFocused()) {
      await until(() => run('document.hasFocus() && !document.hidden'), 'panel focused before synthetic speech')
      await run('document.querySelector(".dive-record").click()')
      await until(() => run('innerWidth === 380 && innerHeight === 252 && document.querySelector("output")?.textContent === "把标题"'), 'voice window and initial words')
      reply({ type: 'partial', text: '把标题改成周'.repeat(20) })
      await until(() => run('document.querySelector("output")?.textContent === "把标题改成周".repeat(20)'), 'interim text replacement')
      assert(await run('document.querySelector(".dive-time").getBoundingClientRect().bottom <= innerHeight'))
      await run('document.querySelector(".dive-status button").click()')
      await until(() => run('document.querySelector(".composer textarea")?.value === "把标题改成周报"'), 'final editable transcript')
      assert.deepEqual(dictationCommands, ['start\n', 'finish\n'])
      await run('document.querySelector(".dive-collapse").click()')
      console.log('PASS: synthetic streaming dictation in the foreground panel')
    } else {
      await assert.rejects(run('window.kundivePanel.dictate({id:1,action:"begin"})'))
      assert.deepEqual(dictationCommands, [])
      assert(!speech.stdout.listenerCount('data'))
      await run('window.kundivePanel.setLayout("voice")')
      await until(() => run('innerWidth === 380 && innerHeight === 252'), 'voice window bounds')
      await run('window.kundivePanel.setLayout("compact")')
      console.log('PASS: unfocused panel rejects dictation. Foreground speech check skipped.')
    }
    await until(() => run('innerWidth === 320 && innerHeight === 88'), 'restore compact bounds')
    panel.hide()
    await until(() => !panel.isVisible(), 'panel hidden before reopen')
    await open()
    await until(() => panel.isVisible(), 'hidden panel restored by open')
    assert.equal(BrowserWindow.getAllWindows().length, 2)
    assert.equal(getPanel(), panel)
    await run(`(() => {
      const el = document.querySelector('.dive-open')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Preview this title')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await until(() => run('!!document.querySelector(".dive-send")'), 'typed instruction')
    // In this read-only build the quick bar cannot submit desktop actions.
    assert(await run('document.querySelector(".dive-send").disabled'))
    await run('document.querySelector(".dive-setup").click()')
    await until(() => run('!!document.querySelector("#setup-next")'), 'direct inline setup')
    await until(() => run('innerWidth === 460 && innerHeight > 88 && !!document.querySelector(".scope .link") && !!document.querySelector(".composer textarea")'), 'expanded permission setup')
    async function checkUnsent() {
      assert.equal(await run('document.querySelector(".composer textarea").value'), 'Preview this title')
      assert(await run(`Array.from(document.querySelectorAll('button.row')).some(button =>
        button.innerText.includes('目标窗口') && !button.querySelector('bdi'))`), 'window picker has no selected target')
      assert.equal(await run('document.querySelector(".setup-confirm .primary").disabled'), true, 'submit requires a target and explicit scope')
      assert.equal(starts, 0, 'setup must not submit an instruction')
    }
    await checkUnsent()
    await until(() => run('document.querySelectorAll(".setup-models button").length === 2'), 'both model options')
    assert.equal(await run('typeof window.kunGui + ":" + typeof window.kundiveLauncher'), 'undefined:undefined')
    assert.equal(await run('document.querySelector(".segments:not(.desktop-scope) button:last-child").disabled'), true)
    await open()
    assert.equal(BrowserWindow.getAllWindows().length, 2)
    assert.equal(getPanel(), panel)
    await workbench('window.kundiveLauncher.onSelection(value => { window.binding = value }); true')
    await run('document.querySelectorAll(".setup-models button")[1].click()')
    await until(() => run('document.querySelector(".sharing")?.innerText.includes("account-two / writer")'), 'selection round trip')
    assert.deepEqual(kun.lab.kundive, { enabled: true, providerId: 'two', accountId: 'account-two', model: 'writer' })
    await until(() => workbench('window.binding?.providerId === "two"'), 'workbench selection notification')
    assert.deepEqual(await workbench('window.binding'), { providerId: 'two', accountId: 'account-two', model: 'writer' })
    if (background) assert.equal(children.length, 0, 'background panel must not start a helper')
    panel.setSize(340, 480)
    await until(() => run('window.innerWidth === 340'), 'narrow panel')
    assert(await run('Array.from(document.querySelectorAll("body,main,.card")).every(el => el.scrollWidth <= el.clientWidth + 1)'))
    const manual = !panel.isFocused() && !children.length
    if (manual) await run('document.querySelector(".scope .link").click()') // no auto-navigation in background
    await until(() => run('!!document.querySelector(".scope input[type=checkbox]")'), 'native preflight')
    assert.equal(children.length, 1)
    const missing = await run('!!document.querySelector(".scope .request")')
    assert.deepEqual(settingsLinks, !manual && missing ? ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'] : [])
    assert(!stopped(children[0]))
    assert.equal(await run('!!document.querySelector(".scope input:checked")'), false, 'preflight must not opt into sharing')
    if (missing) assert(await run('document.querySelector(".scope input[type=checkbox]").disabled'))
    await checkUnsent()
    console.log('PASS: instruction retained without submitting during setup, model selection and permission preflight')
    await run('window.kundivePanel.stop()')
    await until(() => stopped(children[0]), 'helper exit on stop')
    // Present fixture states without a live planner, real approval token or desktop input.
    async function present(state, selector, height) {
      panel.webContents.send('kundive:state', state)
      await until(() => run(`innerWidth === 424 && innerHeight === ${height} && !!document.querySelector('${selector}')`), state.phase)
      assert(await run(`Array.from(document.querySelectorAll('${selector}, ${selector} button')).every(el => {
        const box = el.getBoundingClientRect()
        return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight
      })`), state.phase)
      if (selector === '.hud-review') return
      const result = selector === '.hud-result'
      assert(await run(`(() => {
        const hud = document.querySelector('${selector}')
        const bounds = hud.getBoundingClientRect()
        const buttons = [...hud.querySelectorAll('button')]
        return buttons.some(b => b.textContent.includes('${result ? '查看结果' : '停止'}')) &&
          ${result ? '!!hud.querySelector("button.close")' : 'true'} &&
          hud.scrollWidth <= hud.clientWidth + 1 && hud.scrollHeight <= hud.clientHeight + 1 &&
          buttons.every(button => {
            const box = button.getBoundingClientRect()
            return box.width > 0 && box.height > 0 && box.left >= bounds.left && box.right <= bounds.right &&
              box.top >= bounds.top && box.bottom <= bounds.bottom && button.scrollWidth <= button.clientWidth + 1 &&
              button.scrollHeight <= button.clientHeight + 1
          })
      })()`), state.phase + ': actions must fit inside the HUD')
    }
    await present({ phase: 'planning', step: 1 }, '.hud-progress', 130)
    await present({ phase: 'approval', step: 1, action: { kind: 'setText', label: 'Title', text: 'New title' } }, '.hud-review', 410)
    assert(await run('document.querySelector(".hud-actions .primary").disabled'))
    await present({ phase: 'executing', step: 1 }, '.hud-progress', 130)
    await present({ phase: 'done', step: 1, message: 'Fixture result '.repeat(24) }, '.hud-result', 100)
    await run('document.querySelector(".hud-result .close").click()')
    await until(() => run('innerWidth === 320 && !!document.querySelector(".dive-open")'), 'result collapse')
    assert.equal(await run('typeof window.kundivePanel.startDrive + ":" + typeof window.kundivePanel.pauseDrive'), 'function:function')
    if (!panel.isFocused()) await rejectBackgroundDrive(panel, run)
    await checkDriveHud(panel, run)
    await run('window.kundivePanel.permissions()')
    assert.equal(children.length, 2)
    const disabled = structuredClone(settings)
    disabled.agents.kun.lab.kundive.enabled = false
    revoke(settings, disabled)
    kun.lab = disabled.agents.kun.lab
    await until(() => !getPanel() && stopped(children[1]), 'panel and helper exit on disable')
    await assert.rejects(open())
    assert.equal(starts, 0)
    assert.equal(unexpected, 0)
    assert.equal(getPanel(), undefined)
    assert.deepEqual(errors, [])
    console.log('PASS: macOS packaged test shell, built preloads/UI, isolated picker, narrow layout, Swift preflight, stop + disable cleanup')
  } finally {
    if (errors.length) console.error(errors)
    owner.destroy()
  }
}
app.on('window-all-closed', () => {})
app.whenReady().then(test).then(() => {
  writeFileSync(join(app.getPath('userData'), 'probe-result'), 'passed')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
