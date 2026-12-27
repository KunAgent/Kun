'use strict'
// Runs inside a private copy of Electron. No model, live microphone, external
// window enumeration or permission request is part of this test.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { createInterface } = require('node:readline')
const { pathToFileURL } = require('node:url')
const { app, BrowserWindow } = require('electron')
const { spawnKundiveHelper } = require('../../src/main/kundive/helper')
const { createKundiveNative } = require('../../src/main/kundive/native')
const { windowsSpeechLanguages } = require('../../src/main/kundive/windows-speech')
const { APP_LOCALES } = require('../../src/shared/app-locales')

const expectWrite = process.env.KUNDIVE_QA_EXPECT_WRITE === '1'

function launch(args) {
  const worker = spawnKundiveHelper(args)
  assert.equal(worker.spawnfile, join(process.resourcesPath, 'native', 'kundive-helper.exe'))
  worker.stdin.on('error', () => {}) // Exit and output are checked independently.
  return worker
}

async function probe(...args) {
  const worker = launch(args)
  const closed = once(worker, 'close')
  const lines = createInterface({ input: worker.stdout })
  const messages = []
  const timer = setTimeout(() => worker.kill(), 25000)
  try {
    for await (const line of lines) messages.push(JSON.parse(line))
    assert.deepEqual(await closed, [0, null], args[0])
    assert.equal(messages.length, 1, args[0])
    return messages[0]
  } finally {
    clearTimeout(timer)
  }
}

async function boundary() {
  const entry = pathToFileURL(join(app.getAppPath(), 'fixture.html')).href
  const panel = new BrowserWindow({
    show: false, focusable: false, webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: join(app.getAppPath(), 'kundive.cjs'),
      additionalArguments: [`--kundive-panel=${encodeURIComponent(entry)}`]
    }
  })
  const native = createKundiveNative(() => {})
  try {
    const contents = panel.webContents
    contents.ipc.handle('kundive:permissions', (event, kind) => {
      assert.equal(event.senderFrame, contents.mainFrame)
      assert.equal(event.senderFrame.url, entry)
      assert.equal(kind, undefined)
      return native.request('permissions')
    })
    await panel.loadURL(entry)
    assert.equal(await contents.executeJavaScript('typeof window.kundivePanel.startDrive'), 'function')
    assert.equal(await contents.executeJavaScript('typeof window.kunGui'), 'undefined')
    const access = await contents.executeJavaScript('window.kundivePanel.permissions()')
    assert.equal(typeof access.accessibility, 'boolean')
    assert.equal(access.input, expectWrite, 'unexpected helper capability or unavailable interactive desktop')
    return access
  } finally {
    native.stop()
    panel.destroy()
  }
}

async function run() {
  assert.equal(process.platform, 'win32')
  assert.equal(app.isPackaged, true)
  assert.equal(app.getAppPath(), join(process.resourcesPath, 'app'))
  const access = await boundary()
  assert.deepEqual(await probe('--self-test'), { status: 'passed' })
  const status = await probe('--speech-status', 'zh')
  assert(Array.isArray(status.languages) && status.languages.every(tag => typeof tag === 'string'))
  assert.equal(status.supported, status.languages.some(tag => /^zh(-|$)/i.test(tag)))
  if (status.supported) assert(status.languages.includes(status.locale) && /^zh(-|$)/i.test(status.locale))
  const installed = new Set(status.languages.map(tag => tag.split('-')[0].toLowerCase()))
  assert.deepEqual(await windowsSpeechLanguages('zh', new AbortController().signal),
    APP_LOCALES.filter(tag => installed.has(tag)))
  const speech = await probe('--speech-fixture')
  assert(['passed', 'skipped'].includes(speech.status), 'SAPI in-memory recognition failed')
  if (speech.status === 'skipped') assert(['no-matching-voice', 'no-recognizer'].includes(speech.reason))
  let windowTest = 'skipped'
  if (access.accessibility) {
    const expected = expectWrite ? { status: 'passed', verifiedText: true } : { status: 'passed' }
    assert.deepEqual(await probe('--fixture-test'), expected)
    windowTest = 'passed'
  }

  // Leave one verified, live helper behind when the Electron parent goes
  // away. The outer runner checks that the original child exits by itself.
  const child = launch([])
  const lines = createInterface({ input: child.stdout })
  const result = once(lines, 'line', { signal: AbortSignal.timeout(8000) })
  child.stdin.write('{"id":1,"op":"ping"}\n')
  const [line] = await result
  assert.deepEqual(JSON.parse(line), { id: 1, ok: true, result: { version: 2 } })
  assert.equal(child.exitCode, null)
  writeFileSync(join(app.getPath('userData'), 'report.json'), JSON.stringify({
    executable: process.execPath, helperPid: child.pid, windowTest,
    speech: speech.status, languages: status.languages
  }))
  app.exit(0)
}

app.on('window-all-closed', () => {})
app.whenReady().then(run).catch(error => {
  console.error(error)
  app.exit(1)
})
