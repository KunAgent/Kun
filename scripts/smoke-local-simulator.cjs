// Run with Electron, not node. Default: real sandboxed preload + enumeration only.
// --ios or --android additionally exercises a fresh, disposable local device.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { homedir, tmpdir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { setTimeout: sleep } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain } = require('electron')
const { buildSync } = require('esbuild')

const temporary = mkdtempSync(join(tmpdir(), 'kun-simulator-'))
const name = 'KunSmoke_' + randomUUID().replaceAll('-', '')
const file = join(temporary, 'index.html')
const run = (binary, ...args) => execFileSync(binary, args, {
  encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe']
}).trim()
const simctl = (...args) => run('/usr/bin/xcrun', 'simctl', ...args)
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), 'Library/Android/sdk')
const adb = (...args) => run(join(sdk, 'platform-tools/adb'), '-L', 'tcp:5037', ...args)
app.setPath('userData', join(temporary, 'profile'))
app.on('window-all-closed', () => {})
// The production preload asks synchronously for the content-script plan before exposing kunGui.
ipcMain.on('extension:content-script:bootstrap', event => { event.returnValue = null })

function makeIos() {
  const runtime = JSON.parse(simctl('list', 'runtimes', 'available', '-j')).runtimes.find(r =>
    r.isAvailable && r.identifier.includes('.iOS-') && r.supportedDeviceTypes?.some(d => d.productFamily === 'iPhone'))
  assert.ok(runtime, 'Install an iOS runtime first')
  const type = runtime.supportedDeviceTypes.find(d => d.name === 'iPhone SE (3rd generation)')
    ?? runtime.supportedDeviceTypes.find(d => d.productFamily === 'iPhone')
  const id = simctl('create', name, type.identifier, runtime.identifier)
  assert.match(id, /^[0-9a-f-]{36}$/i)
  return { id, async cleanup() {
    const device = Object.values(JSON.parse(simctl('list', 'devices', '-j')).devices).flat().find(d => d.udid === id)
    assert.equal(device?.name, name)
    if (device.state !== 'Shutdown') simctl('shutdown', id)
    simctl('delete', id)
  } }
}

function makeAndroid() {
  // Do not touch ~/.android/avd, persistent images or another developer's emulator.
  assert.equal(process.platform, 'darwin', 'This disposable AVD fixture targets Apple Silicon')
  assert.equal(process.arch, 'arm64')
  process.env.ANDROID_HOME = sdk
  process.env.ANDROID_AVD_HOME = join(temporary, 'avd')
  for (const key of Object.keys(process.env)) {
    if (/^(ADB_|ANDROID_ADB_|ANDROID_SERIAL$)/i.test(key)) delete process.env[key]
  }
  const dir = join(process.env.ANDROID_AVD_HOME, name + '.avd')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(process.env.ANDROID_AVD_HOME, name + '.ini'), `avd.ini.encoding=UTF-8\npath=${dir}\ntarget=android-36\n`)
  writeFileSync(join(dir, 'config.ini'), [
    `AvdId=${name}`, `avd.ini.displayname=${name}`, 'abi.type=arm64-v8a', 'hw.cpu.arch=arm64',
    'image.sysdir.1=system-images/android-36/google_apis/arm64-v8a/', 'tag.id=google_apis',
    'hw.ramSize=2048', 'hw.cpu.ncore=4', 'hw.lcd.width=480', 'hw.lcd.height=854', 'hw.lcd.density=240',
    'hw.gpu.enabled=yes', 'hw.gpu.mode=auto', 'hw.keyboard=yes', 'hw.audioInput=no',
    'hw.camera.back=none', 'hw.camera.front=none', 'disk.dataPartition.size=6G', 'fastboot.forceColdBoot=yes', ''
  ].join('\n'))
  const matching = () => adb('devices').split(/\r?\n/).flatMap(line => {
    const serial = line.match(/^(emulator-\d+)\s+(?:device|offline)$/)?.[1]
    if (!serial) return []
    try { return adb('-s', serial, 'emu', 'avd', 'name').split(/\r?\n/)[0] === name ? [serial] : [] }
    catch { return [] }
  })
  return { id: name, async cleanup() {
    // A cancelled start can precede the first ADB registration by several seconds.
    let matches = matching()
    for (let i = 0; !matches.length && i < 40; i++) {
      await sleep(500)
      matches = matching()
    }
    assert.equal(matches.length, 1, 'Cannot confirm the test AVD identity; check the fixture directory')
    adb('-s', matches[0], 'emu', 'kill')
    for (let i = 0; i < 60; i++) {
      await sleep(500)
      if (!adb('devices').includes(matches[0] + '\t')) return
    }
    throw new Error('Disposable Android emulator did not exit')
  } }
}

async function main() {
  const bundle = (source, output) => buildSync({ entryPoints: [join(__dirname, '..', source)],
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: join(temporary, output) })
  bundle('src/main/local-simulator/register.ts', 'register.cjs')
  bundle('src/preload/index.ts', 'preload.cjs')
  writeFileSync(file, '<!doctype html><title>Kun simulator IPC test</title>Local device verification')
  const open = async (show) => {
    const win = new BrowserWindow({ show: false, width: 360, height: 200, x: 20, y: 50,
      webPreferences: { preload: join(temporary, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } })
    await win.loadFile(file)
    if (show) win.showInactive()
    return win
  }
  const window = await open(true)
  window.on('hide', () => console.log('Fixture window hidden'))
  window.on('minimize', () => console.log('Fixture window minimized'))
  const { registerLocalSimulatorIpc } = require(join(temporary, 'register.cjs'))
  const shutdown = registerLocalSimulatorIpc({ ipcMain, getMainWindow: () => window, getTrustedRendererUrl: () => pathToFileURL(file).href })
  const call = (method, value, target = window) => target.webContents.executeJavaScript(
    `window.kunGui.localSimulator.${method}(${JSON.stringify(value)})`)
  const auxiliary = await open(false)
  await assert.rejects(call('list', 'ios', auxiliary), /SIMULATOR_NOT_ALLOWED/)
  auxiliary.destroy()
  console.log('PASS: secondary window rejected; Electron', process.versions.electron)
  try {
    for (const platform of ['ios', 'android']) {
      const test = process.argv.includes('--' + platform)
      if (!test && (process.argv.includes('--ios') || process.argv.includes('--android'))) continue
      const fixture = test ? (platform === 'ios' ? makeIos() : makeAndroid()) : undefined
      try {
        const inventory = await call('list', platform)
        console.log(platform, inventory.issue ?? 'available', inventory.devices.length)
        if (!fixture) continue
        assert.ok(!inventory.issue && inventory.devices.some(d => d.id === fixture.id && d.name === name && !d.booted))
        const start = viewId => call('start', { viewId, platform, deviceId: fixture.id })
        const viewId = randomUUID()
        const started = Date.now()
        await start(viewId)
        console.log(platform, 'ready after', Date.now() - started, 'ms')
        const frame = await call('frame', viewId)
        assert.match(frame.image.slice(0, 27), /^data:image\/jpeg;base64,\/9j/)
        assert.ok(frame.width > 0 && frame.height > 0)
        console.log(platform, 'first JPEG', frame.width, frame.height)
        for (const [index, input] of [{ kind: 'button', button: 'home' }, { kind: 'tap', x: 0.5, y: 0.45 },
          { kind: 'swipe', x: 0.8, y: 0.5, endX: 0.2, endY: 0.5, durationMs: 400 }].entries()) {
          console.log('Testing', platform, input.kind)
          await call('input', { viewId, sequence: index + 1, input })
          await call('frame', viewId)
        }
        await call('stop', viewId)
        await assert.rejects(call('frame', viewId), /SIMULATOR_SESSION_ENDED/)
        assert.ok((await call('list', platform)).devices.some(d => d.id === fixture.id && d.booted))
        const secondId = randomUUID()
        await start(secondId)
        await call('frame', secondId)
        window.hide()
        await sleep(500)
        window.showInactive()
        await assert.rejects(call('frame', secondId), /SIMULATOR_SESSION_ENDED/)
        console.log('PASS:', platform, 'cold start, input, detach, warm attach, hide revocation')
      } finally {
        if (fixture) {
          await fixture.cleanup()
          console.log('Removed disposable', platform, 'device')
        }
      }
    }
  } finally {
    await shutdown()
    window.destroy()
  }
}

app.whenReady().then(main).then(() => {
  rmSync(temporary, { recursive: true, force: true })
  app.exit(0)
}, error => {
  console.error(error.message, 'Fixture directory retained for inspection:', temporary)
  app.exit(1)
})
