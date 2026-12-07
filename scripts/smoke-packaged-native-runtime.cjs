'use strict'

const assert = require('node:assert/strict')
const { realpathSync } = require('node:fs')
const { createRequire } = require('node:module')
const { isAbsolute, join, relative, sep } = require('node:path')

const TERMINAL_OUTPUT = 'kun-packaged-pty-ready'

function loadPackagedDependency(resources, requireFromPackage, name) {
  const resolved = requireFromPackage.resolve(name)
  const path = relative(resources, resolved)
  assert.ok(
    !isAbsolute(path) && (path.startsWith(`app.asar${sep}`) || path.startsWith(`app.asar.unpacked${sep}`)),
    `Packaged native runtime resolved ${name} outside the app: ${resolved}`
  )
  return requireFromPackage(name)
}

async function checkTerminal(spawn, { platform = process.platform, timeoutMs = 12_000 } = {}) {
  const windows = platform === 'win32'
  // ConPTY needs a console executable. Packaged Kun.exe is a GUI executable
  // even with ELECTRON_RUN_AS_NODE set; cmd also exits without needing input.
  const executable = windows
    ? process.env.ComSpec || join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
    : process.execPath
  const args = windows ? ['/d', '/q', '/c', 'echo', TERMINAL_OUTPUT] : ['-e', [
    'process.stdin.setRawMode?.(true)',
    'process.stdin.once("data", () => process.exit(0))',
    `process.stdout.write(${JSON.stringify(TERMINAL_OUTPUT)})`
  ].join('; ')]
  const terminal = spawn(executable, args, { cwd: process.cwd(), env: process.env, useConpty: true })
  let timeout, dataListener, exitListener
  let exited = false
  try {
    await new Promise((resolve, reject) => {
      let output = ''
      let receivedOutput = false
      timeout = setTimeout(() => {
        reject(new Error('Packaged terminal timed out waiting for probe output and exit'))
      }, timeoutMs)
      dataListener = terminal.onData((data) => {
        output = (output + data).slice(-8192)
        if (receivedOutput || !output.includes(TERMINAL_OUTPUT)) return
        receivedOutput = true
        if (!windows) {
          try { terminal.write('\r') } catch (error) { reject(error) }
        }
      })
      exitListener = terminal.onExit(({ exitCode }) => {
        exited = true
        if (exitCode !== 0 || !receivedOutput) {
          reject(new Error(`Packaged terminal probe failed (exit ${exitCode}): ${output}`))
          return
        }
        resolve()
      })
    })
  } catch (error) {
    if (!exited) {
      try { terminal.kill() } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Packaged terminal probe and cleanup failed')
      }
    }
    throw error
  } finally {
    clearTimeout(timeout)
    dataListener?.dispose()
    exitListener?.dispose()
  }
}

async function probePackagedNativeRuntime(resources, expectedElectronVersion) {
  assert.equal(process.versions.electron, expectedElectronVersion, 'Packaged Electron version')
  const packagedResources = realpathSync(resources)
  const requireFromPackage = createRequire(join(packagedResources, 'app.asar', 'package.json'))
  const Database = loadPackagedDependency(packagedResources, requireFromPackage, 'better-sqlite3')
  const database = new Database(':memory:')
  try {
    assert.equal(database.prepare('SELECT 42 AS answer').get().answer, 42)
  } finally {
    database.close()
  }
  const ssh = loadPackagedDependency(packagedResources, requireFromPackage, 'ssh2')
  assert.equal(typeof ssh.Client, 'function')
  const { spawn } = loadPackagedDependency(packagedResources, requireFromPackage, 'node-pty')
  await checkTerminal(spawn)
  return { electron: process.versions.electron, arch: process.arch, sqlite: true, pty: true, ssh: true }
}

function assertPackagedNativeRuntime(executable, resources) {
  const { runPackagedKun } = require('./smoke-packaged-extension-desktop-runtime.cjs')
  const electron = require('../package.json').devDependencies.electron
  const output = runPackagedKun(executable, __filename, [resources, electron], process.env, 25_000)
  const result = JSON.parse(output.trim().split('\n').at(-1))
  assert.deepEqual(result, { electron, arch: process.arch, sqlite: true, pty: true, ssh: true })
  process.stdout.write(`Packaged native runtime OK: ${JSON.stringify(result)}\n`)
}

if (require.main === module) {
  // node-pty can leave native ConPTY handles open even after a successful probe
  // or failed kill. This probe owns its own process, so exit once output flushes.
  probePackagedNativeRuntime(process.argv[2], process.argv[3]).then(
    result => process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0)),
    error => process.stderr.write(`${require('node:util').inspect(error)}\n`, () => process.exit(1))
  )
}

module.exports = { assertPackagedNativeRuntime, checkTerminal }
