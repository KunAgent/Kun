#!/usr/bin/env node
'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const src = path.join(root, 'native/kundive/m0')
const cache = path.join(root, '.cache/kundive-m0')
const bundle = 'local.kundive.m0.probe'
const args = process.argv.slice(2)
const permissions = ['screen', 'accessibility', 'input', 'microphone']
const manual = args.length === 3 && args[0] === '--request' && permissions.includes(args[1]) &&
  args[2] === '--confirm-system-dialog' && process.stdin.isTTY && process.stdout.isTTY
assert.ok(!args.length || manual, 'Manual requests require an interactive terminal, one permission and explicit confirmation')
assert.equal(process.platform, 'darwin')
process.umask(0o077)
fs.mkdirSync(cache, { recursive: true })
assert.equal(fs.realpathSync(cache), cache)
const run = fs.mkdtempSync(path.join(cache, 'run-'))
const app = path.join(run, 'M0Probe.app')
const contents = path.join(app, 'Contents')
const env = {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: run, CFFIXED_USER_HOME: run, TMPDIR: run + '/',
  CLANG_MODULE_CACHE_PATH: path.join(run, 'modules'), SWIFT_MODULECACHE_PATH: path.join(run, 'modules')
}
function exec(tool, args, timeout = 120000) {
  execFileSync(tool, args, { cwd: run, env, timeout, stdio: ['ignore', 'inherit', 'inherit'] })
}

function build() {
  const bin = path.join(contents, 'MacOS')
  const helpers = path.join(contents, 'Helpers')
  fs.mkdirSync(bin, { recursive: true })
  fs.mkdirSync(helpers)
  fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>M0Probe</string>
<key>CFBundleIdentifier</key><string>${bundle}</string>
<key>CFBundleName</key><string>M0Probe</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSUIElement</key><true/>
<key>LSMinimumSystemVersion</key><string>14.4</string>
<key>NSMicrophoneUsageDescription</key><string>仅由手动测试请求麦克风权限，不录音。</string>
</dict></plist>`)
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  const swift = ['swiftc', '-target', `${arch}-apple-macosx14.4`, '-module-cache-path', env.SWIFT_MODULECACHE_PATH]
  const files = names => names.map(name => path.join(src, name + '.swift'))
  const main = files(['Permissions', 'Fixture', 'Stop', 'Models', 'Probe'])
  if (!manual) {
    // Check manual-only API signatures without linking any request code into the default app.
    exec('/usr/bin/xcrun', [...swift, '-typecheck', '-D', 'MANUAL_PERMISSION', ...main])
    exec('/usr/bin/xcrun', [...swift, ...files(['Permissions', 'Helper']), '-o', path.join(helpers, 'M0Helper')])
  }
  exec('/usr/bin/xcrun', [...swift, ...(manual ? ['-D', 'MANUAL_PERMISSION'] : []), ...main, '-o', path.join(bin, 'M0Probe')])
}

function gone(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 1)
  // Signal 0 is an existence check only, scoped to the PID in this run's private handshake.
  try { process.kill(pid, 0); return false } catch (error) {
    if (error.code !== 'ESRCH') throw error
    return true
  }
}

// LaunchServices may finish -W before the kernel has reaped the process.
function until(check, message) {
  const deadline = performance.now() + 5000
  const sleeper = new Int32Array(new SharedArrayBuffer(4))
  while (performance.now() < deadline) {
    const result = check()
    if (result) return result
    Atomics.wait(sleeper, 0, 0, 50)
  }
  throw new Error(message)
}

function checkExit(parent) {
  return until(() => {
    const lines = fs.readFileSync(path.join(run, 'orphan.jsonl'), 'utf8').split('\n').slice(0, -1)
    const [hello, ack, stop] = lines.map(line => JSON.parse(line))
    if (stop && gone(hello.pid)) {
      assert.equal(hello.parent, parent)
      assert.equal(hello.version, 1)
      assert.equal(ack.ack, 1)
      assert.ok(['parent', 'eof'].includes(stop.exit))
      return { ...hello, reason: stop.exit, gone: true }
    }
  }, 'Missing helper exit after .app exit')
}

function smoke() {
  build()
  exec('/usr/bin/open', ['-n', '-g', '-W', '--env', `HOME=${run}`, '--env', `CFFIXED_USER_HOME=${run}`,
    '--env', `TMPDIR=${run}/`, app, ...(manual ? ['--args', ...args] : [])], manual ? 100000 : 30000)
  const data = JSON.parse(fs.readFileSync(path.join(run, 'result.json'), 'utf8'))
  assert.equal(data.bundle, bundle)
  assert.equal(data.failure, undefined)
  until(() => gone(data.pid), 'App PID still present after open -W')
  if (manual) {
    assert.equal(data.requested, args[1])
    return data
  }
  data.onAppExit = checkExit(data.pid)
  assert.deepEqual(Object.keys(data.helpers).sort(), ['eof', 'protocol', 'timeout'])
  until(() => Object.values(data.helpers).every(gone), 'Helper PID still present after waitUntilExit')
  assert.deepEqual(data.preflight, data.after)
  for (const report of [data.preflight, data.onAppExit.preflight]) {
    assert.deepEqual(Object.keys(report).sort(), [...permissions].sort())
    assert.ok(Number.isInteger(report.microphone))
    for (const p of permissions.slice(0, 3)) assert.equal(typeof report[p], 'boolean')
  }
  assert.equal(data.selectionChecks, 8)
  assert.equal(Object.keys(data.stop).length, 13)
  assert.ok(Object.values(data.stop).every(v => v === true))
  assert.ok(data.controls.annotationPixel && data.controls.excludedSecure)
  assert.deepEqual(data.controls.staleRejected, ['label', 'field', 'enabled', 'window', 'replacement'])
  assert.equal(data.planning.blockedCallsDelivered, 0)
  assert.deepEqual(data.planning.calls, ['A:controls', 'B:frame'])
  assert.equal(data.planning.task, '标题在哪里？')
  assert.equal(data.planning.textRef, 7)
  assert.deepEqual(data.planning.imageSize, [640, 320])
  assert.ok(data.planning.maxEdgeErrorPt <= 2 && data.planning.occluderExcluded)
  return data
}

try {
  console.log(JSON.stringify(smoke(), null, 2))
} finally {
  fs.rmSync(run, { recursive: true, force: true })
}
