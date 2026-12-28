'use strict'

// Run the helper shipped by NSIS, not a second build. No microphone or user
// windows are opened: the UIA fixture owns its window, and SAPI uses memory.
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { join, resolve } = require('node:path')
const { createInterface } = require('node:readline')

async function smoke(resources, strict) {
  assert.equal(process.platform, 'win32')
  const cwd = join(resources, 'native')
  const helper = join(cwd, 'kundive-helper.exe')
  const env = { KUNDIVE_PARENT_PID: String(process.pid), PATH: join(process.env.SystemRoot, 'System32') }
  for (const key of ['SystemRoot', 'WINDIR', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData',
    'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles', 'TEMP', 'TMP']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const options = { cwd, env, windowsHide: true, timeout: 30000 }
  const probe = (...args) => JSON.parse(execFileSync(helper, args, { ...options, encoding: 'utf8' }))
  // Use the installed ASAR's renderer and preload, without opening user windows.
  // The local Electron test host can load an ASAR path directly.
  const electron = require('electron')
  for (const args of [[], ['--gemini']]) {
    execFileSync(electron, [join(__dirname, 'smoke-kundive-live.cjs'), join(resources, 'app.asar', 'out'), ...args],
      { ...options, timeout: 50000, stdio: 'inherit' })
  }
  assert.deepEqual(probe('--self-test'), { status: 'passed' }) // Includes mixed-DPI display geometry.
  const speech = probe('--speech-fixture')
  if (speech.status === 'skipped') assert(['no-matching-voice', 'no-recognizer'].includes(speech.reason))
  else assert.equal(speech.status, 'passed')

  const worker = spawn(helper, [], { ...options, stdio: ['pipe', 'pipe', 'ignore'] })
  const closed = once(worker, 'close')
  const lines = createInterface({ input: worker.stdout })
  const replies = []
  worker.stdin.on('error', () => {}) // Early exit is checked below.
  worker.stdin.write('{"id":1,"op":"ping"}\n{"id":2,"op":"permissions"}\n')
  for await (const line of lines) {
    replies.push(JSON.parse(line))
    if (replies.length === 2) worker.stdin.end()
  }
  assert.deepEqual(await closed, [0, null])
  assert.deepEqual(replies[0], { id: 1, ok: true, result: { version: 2 } })
  assert.equal(replies[1].id, 2)
  assert.equal(replies[1].ok, true)
  const { accessibility } = replies[1].result
  assert.equal(typeof accessibility, 'boolean')
  if (accessibility) assert.equal(probe('--fixture-test').status, 'passed')
  console.log(`NSIS KunDive: speech=${speech.reason || speech.status}, UIA=${accessibility ? 'passed' : 'no-interactive-desktop'}`)
  if (strict) {
    assert.equal(speech.status, 'passed', 'A matching SAPI voice and recognizer are required')
    assert.equal(accessibility, true, 'An interactive desktop is required')
  }
}

assert.ok(process.argv[2], 'Pass the installed Kun resources directory')
smoke(resolve(process.argv[2]), process.argv.includes('--require-interactive')).catch(error => {
  console.error(error)
  process.exitCode = 1
})
