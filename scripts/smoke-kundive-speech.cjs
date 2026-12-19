#!/usr/bin/env node
'use strict'

// Preflight only. Launch both Electron hosts via LaunchServices, without
// opening a microphone, requesting consent or loading a Kun profile.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const { join, resolve } = require('node:path')

async function probe() {
  const { app, systemPreferences } = require('electron')
  await app.whenReady()
  try {
    const helper = app.isPackaged ? join(process.resourcesPath, 'native/kundive-helper')
      : join(app.getAppPath(), '.cache/kundive-native', process.arch, 'kundive-helper')
    const status = () => JSON.parse(execFileSync(helper, ['--speech-status', 'zh-CN'], {
      cwd: '/', env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 8_000
    }))
    const microphone = () => systemPreferences.getMediaAccessStatus('microphone')
    const check = () => ({ microphone: microphone(), helper: status() })
    fs.writeFileSync(join(app.getPath('userData'), 'speech.json'), JSON.stringify({
      packaged: app.isPackaged, executable: process.execPath, before: check(), after: check()
    }))
    app.exit(0)
  } catch (error) { console.error(error); app.exit(1) }
}

function smoke() {
  const { buildKundiveHelper, developmentElectron, speechUsage } = require('./build-kundive-helper.cjs')
  assert.equal(process.platform, 'darwin')
  assert.equal(process.argv.length, 2)
  process.umask(0o077)
  const root = resolve(__dirname, '..')
  const cache = join(root, '.cache/kundive-speech')
  fs.mkdirSync(cache, { recursive: true })
  assert.equal(fs.realpathSync(cache), cache)
  const run = fs.mkdtempSync(join(cache, 'run-'))
  function exec(file, args) {
    return execFileSync('/usr/bin/' + file, args, { cwd: run, encoding: 'utf8', timeout: 30_000 })
  }
  function fixture(app) {
    fs.mkdirSync(app, { recursive: true })
    fs.copyFileSync(__filename, join(app, 'probe.cjs'))
    fs.writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'kundive-speech-probe', main: 'probe.cjs' }))
  }
  function launch(bundle, project) {
    exec('codesign', ['--verify', bundle])
    const plist = join(bundle, 'Contents/Info.plist')
    for (const [key, value] of Object.entries(speechUsage)) {
      assert.equal(exec('plutil', ['-extract', key, 'raw', plist]).trim(), value)
    }
    const profile = fs.mkdtempSync(join(run, 'profile-'))
    exec('open', ['-n', '-g', '-W', '--env', `HOME=${run}`, '--env', `CFFIXED_USER_HOME=${run}`,
      '--env', `TMPDIR=${run}/`, bundle, '--args', ...(project ? [project] : []),
      `--user-data-dir=${profile}`, '--disable-background-networking'])
    const result = JSON.parse(fs.readFileSync(join(profile, 'speech.json'), 'utf8'))
    assert.equal(result.packaged, !project)
    assert.equal(resolve(result.executable, '../../..'), bundle)
    assert.deepEqual(result.before, result.after)
    const { microphone, helper } = result.before
    assert.equal(helper.usage, true)
    assert.equal(helper.locale, 'zh-CN')
    assert.equal(helper.supported, true)
    assert.ok([0, 1, 2, 3].includes(helper.speech))
    assert.equal(microphone, ['not-determined', 'restricted', 'denied', 'granted'][helper.microphone])
    console.log(JSON.stringify({ packaged: result.packaged, microphone, helper }))
  }
  try {
    const project = join(run, 'project')
    fixture(project)
    const helper = buildKundiveHelper({ dir: join(project, '.cache/kundive-native', process.arch) })
    const dev = developmentElectron(join(run, 'dev'))
    launch(resolve(dev, '../../..'), project)

    // Mirror the installed layout and hardened runtime with ad-hoc signatures.
    const bundle = join(run, 'KunSpeechProbe.app')
    const contents = join(bundle, 'Contents')
    exec('ditto', [resolve(require('electron'), '../../..'), bundle])
    fs.renameSync(join(contents, 'MacOS/Electron'), join(contents, 'MacOS/KunSpeechProbe'))
    const info = { CFBundleIdentifier: 'local.kundive.speech.probe',
      CFBundleExecutable: 'KunSpeechProbe', CFBundleName: 'KunSpeechProbe', ...speechUsage }
    for (const [key, value] of Object.entries(info)) {
      exec('plutil', ['-replace', key, '-string', value, join(contents, 'Info.plist')])
    }
    const native = join(contents, 'Resources/native')
    fs.mkdirSync(native)
    const bundled = join(native, 'kundive-helper')
    fs.copyFileSync(helper, bundled)
    fixture(join(contents, 'Resources/app'))
    for (const [path, entitlements] of [[bundled, 'entitlements.mac.inherit.plist'], [bundle, 'entitlements.mac.plist']]) {
      exec('codesign', ['--force', '--sign', '-', '--timestamp=none', '--options', 'runtime',
        '--entitlements', join(root, 'build', entitlements), path])
      exec('codesign', ['--verify', path])
    }
    launch(bundle)
  } finally {
    fs.rmSync(run, { recursive: true, force: true })
  }
}

if (process.versions.electron) void probe()
else smoke()
