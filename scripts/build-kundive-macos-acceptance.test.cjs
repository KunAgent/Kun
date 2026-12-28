'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { runInNewContext } = require('node:vm')
const { buildEnvironment, checkProfile, probeHelper, stageProfile } = require('./build-kundive-macos-acceptance.cjs')

const profile = 'kundive-macos-acceptance-profile.mjs'
const read = file => readFileSync(join(__dirname, file), 'utf8')

test('macOS acceptance is opt-in, has a distinct identity and does not inherit release settings', () => {
  const env = buildEnvironment({ PATH: 'local', KUN_DIST_DIR: 'prod', KUN_GMAIL_RELEASE_ENABLED: '1',
    KUN_BUILD_KUNDIVE_WINDOWS: 'accepted', CSC_LINK: 'unused', KUN_APP_FLAVOR: 'production' }, '/stage')
  assert.equal(env.KUN_GMAIL_RELEASE_ENABLED, '0')
  for (const key of ['KUN_DIST_DIR', 'KUN_BUILD_KUNDIVE_WINDOWS', 'CSC_LINK']) assert.ok(!(key in env))
  const config = (variables, platform = 'darwin') => {
    const module = {}
    runInNewContext(read('kundive-macos-acceptance.config.cjs'), {
      process: { platform, env: variables }, module,
      require: id => { assert.equal(id, '../electron-builder.config.cjs'); return { mac: {}, directories: {} } }
    })
    return module.exports
  }
  assert.throws(() => config({}), /Use node/)
  assert.throws(() => config({ ...env, KUN_BUILD_KUNDIVE_M3: '1' }), /Use node/)
  assert.throws(() => config(env, 'win32'), /Use node/)
  const app = config(env)
  assert.equal(app.appId, 'com.xingyuzhong.deepseekgui.kundive.acceptance')
  assert.equal(app.extraMetadata.name, 'kundive-acceptance')
  assert.equal(app.extraMetadata.kunAppFlavor, 'development')
  assert.equal(app.directories.output, 'acceptance-dist')
  assert.equal(app.protocols.length, 0)
  assert.equal(app.publish, null)
  assert.equal(app.mac.identity, null)
  assert.equal(app.mac.notarize, false)
})

test('checks two fresh Swift receipts over live pipes, sending only ping', async () => {
  const { PassThrough } = require('node:stream')
  const ok = { version: 2, canOperate: true }
  const timeouts = []
  const reply = (...results) => (file, args, options, callback) => {
    assert.deepEqual([file, args], ['helper', []])
    assert.deepEqual(options.env, { PATH: '/usr/bin:/bin' })
    timeouts.push(options.timeout)
    const stdin = new PassThrough(), stdout = new PassThrough()
    const result = results.shift()
    let sent = false
    stdin.once('data', chunk => {
      assert.deepEqual(JSON.parse(chunk), { id: 1, op: 'ping' })
      queueMicrotask(() => {
        if (result instanceof Error) return callback(result)
        const body = JSON.stringify({ id: 1, ok: true, result })
        stdout.write(body)
        assert.equal(stdin.writableEnded, false)
        sent = true
        stdout.end('\n')
        stdin.once('finish', () => callback(null, body + '\n'))
      })
    })
    stdin.on('finish', () => assert.ok(sent))
    return { stdin, stdout }
  }
  await probeHelper('helper', reply(ok, ok))
  assert.deepEqual(timeouts, [30_000, 10_000])
  for (const result of [{ version: 2 }, { version: 2, canOperate: false }, { version: 1, canOperate: true }]) {
    await assert.rejects(probeHelper('helper', reply(result)), /supervised operation/)
    await assert.rejects(probeHelper('helper', reply(ok, result)), /supervised operation/)
  }
  await assert.rejects(probeHelper('helper', reply(new Error('timeout'))), /timeout/)
})

test('profile is the first import, not just an unused file; stale profile and missing import fail packaging', t => {
  const root = mkdtempSync(join(tmpdir(), 'kd-profile-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'out/main'), { recursive: true })
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts', profile), read(profile))
  const entry = join(root, 'out/main/index.js')
  writeFileSync(entry, 'import "./main.js"')
  const fake = { extractFile: (base, file) => readFileSync(join(base, file)) }
  assert.throws(() => checkProfile(fake, root), /Missing isolated/)
  stageProfile(root)
  checkProfile(fake, root)
  assert.ok(readFileSync(entry, 'utf8').endsWith('import "./main.js"'))
  writeFileSync(join(root, 'out/main/kundive-profile.mjs'), '')
  assert.throws(() => checkProfile(fake, root), /Unexpected isolated/)
})

test('the macOS bootstrap redirects both development settings and the default Manager home before desktop imports', () => {
  const { code } = require('esbuild').transformSync(read(profile), { format: 'cjs' })
  const env = { HOME: '/production', KUN_MANAGER_CONTROL_DIR: '/production', KUN_RUNTIME_DISCOVERY_DIR: '/production',
    KUN_PACKAGED_EXTENSION_DESKTOP_SMOKE: '1' }
  const paths = { home: env.HOME, appData: '/support' }
  const app = { getPath: key => paths[key], setPath: (key, value) => { paths[key] = value } }
  const root = join('/support', 'KunDive Acceptance')
  let directory = false
  const run = () => runInNewContext(code, { process: { env }, require(id) {
    if (id === 'electron') return { app }
    if (id === 'node:path') return { join }
    if (id === 'node:os') return { homedir: () => env.HOME }
    if (id === 'node:fs') return { mkdirSync: path => assert.equal(path, root),
      lstatSync: () => ({ isDirectory: () => directory }) }
    assert.fail(id)
  } })
  assert.throws(run, /Invalid KunDive/)
  assert.equal(env.HOME, '/production')
  directory = true
  run()
  assert.deepEqual(env, { HOME: root })
  assert.deepEqual(paths, { home: root, appData: root })
})
