'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { finished } = require('node:stream/promises')
const { runInNewContext } = require('node:vm')
const asar = require('@electron/asar')
const { build, buildEnvironment, snapshot } = require('./build-kundive-windows-acceptance.cjs')
const { checkMain, checkArchive, checkHelper, checkInstaller, sha256 } = require('./check-kundive-windows-acceptance.cjs')
const root = resolve(__dirname, '..')
const read = name => readFileSync(join(root, name), 'utf8')
const chunk = join('out/main/chunks/panel-ab_cd.js')
const helperPath = '.cache/kundive-native/x64/kundive-helper.exe'
const gate = 'KUN_BUILD_KUNDIVE_WINDOWS'
const settings = { platform: 'win32', arch: 'x64', env: { [gate]: 'accepted', KUN_APP_FLAVOR: 'development' } }

function temp(t) {
  const path = mkdtempSync(join(tmpdir(), 'kundive acceptance '))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}
function put(dir, file, bytes) {
  mkdirSync(dirname(join(dir, file)), { recursive: true })
  writeFileSync(join(dir, file), bytes)
}

async function writeArchive(source, archive) {
  // asar can resolve with the output stream immediately after end(), before
  // the last write is flushed. Wait before reading or replacing the fixture.
  const output = await asar.createPackage(source, archive)
  if (output) await finished(output)
}

function config(file, system, load) {
  const module = { exports: {} }
  runInNewContext(read(file), { module, process: system, require: load, __dirname: root })
  return module.exports
}

test('acceptance builder keeps real hooks and resources but not install, migration, update or signing identity', async () => {
  const base = config('electron-builder.config.cjs', settings, id => {
    if (id === 'node:fs') return { existsSync: () => false }
    return require(id.replace(/^\.\/scripts\//, './'))
  })
  const file = 'scripts/kundive-windows-acceptance.config.cjs'
  assert.throws(() => config(file, { ...settings, env: {} }, assert.fail), /Use node/)
  const app = config(file, settings, id => { assert.equal(id, '../electron-builder.config.cjs'); return base })
  await require('app-builder-lib/out/util/config/config.js').validateConfiguration(JSON.parse(JSON.stringify(app)), {})
  assert.equal(app.beforePack, './scripts/before-pack.cjs')
  assert.equal(app.afterPack, base.afterPack)
  assert.equal(app.afterSign, base.afterSign)
  assert.equal(app.win.extraResources, base.win.extraResources)
  assert.equal(app.win.signExecutable, false)
  assert.equal(app.publish, null)
  assert.equal(app.protocols.length, 0)
  assert.equal(app.extraMetadata.kunAppFlavor, 'development')
  assert.ok(![base.appId, 'com.xingyuzhong.deepseekgui'].includes(app.appId))
  assert.ok(![base.productName, 'Kun'].includes(app.productName))
  assert.equal(app.nsis.include, null)
  assert.equal(app.nsis.runAfterFinish, false)
  assert.equal(app.nsis.shortcutName, app.productName)
  assert.equal(app.directories.output, 'acceptance-dist')
  assert.equal(base.nsis.include, 'build/installer.nsh')
  assert.equal(base.directories.output, 'dist')
})

// Exercise the real config expressions, beforePack decision and minified controller
// without loading Electron, reading release.local.env or invoking any native tool.
async function compile(value) {
  const env = value === undefined ? {} : { [gate]: value }
  const { code } = require('esbuild').transformSync(read('electron.vite.config.ts'), { loader: 'ts', format: 'cjs' })
  const module = {}
  runInNewContext(code, { module, process: { ...settings, env }, require(id) {
    if (id === './scripts/lib/design-model-viewer-plugin') return { designModelViewerPlugin: () => ({}) }
    if (id === 'electron-vite') return { defineConfig: v => v, externalizeDepsPlugin: () => ({}) }
    if (id === '@vitejs/plugin-react') return () => ({})
    return require(id)
  } })
  const main = module.exports.default.main
  const { build: viteBuild } = await import('vite')
  const input = resolve(root, 'src/main/kundive/panel.ts')
  const result = await viteBuild({ configFile: false, envFile: false, publicDir: false, logLevel: 'error',
    define: main.define, build: { ssr: true, write: false, minify: main.build.minify, target: 'node22',
      rollupOptions: { input, external: id => id !== input && !id.replaceAll('\\', '/').includes('/kundive/') && !id.startsWith('./') } } })
  const calls = []
  const exports = {}
  runInNewContext(read('scripts/before-pack.cjs'), { exports, process: { env }, __dirname, require(id) {
    if (id === 'node:child_process') return { execFileSync() {} }
    if (id.startsWith('node:')) return require(id)
    return { buildKundiveHelper: options => calls.push(options.accepted), prepareGitHubAppResource() {},
      prepareGmailNativeResource() {}, validateInstalledKunDependencies() {}, assertMacSigningConfiguration() {} }
  } })
  await exports.default({ electronPlatformName: 'win32', arch: 1, packager: { projectDir: root } })
  assert.deepEqual(calls, [value === 'accepted'])
  assert.equal(main.define.__KUNDIVE_WINDOWS_ACCEPTED__, String(calls[0]))
  assert.equal(main.define.__KUNDIVE_M3_ACCEPTED__, 'false')
  return result.output[0].code
}

let acceptedBundle
const enabledBundle = () => (acceptedBundle ??= compile('accepted'))
for (const value of [undefined, '1', 'accepted']) {
  test(`real Windows switches and bundled controller agree for ${String(value)}`, async t => {
    const dir = temp(t)
    const code = await (value === 'accepted' ? enabledBundle() : compile(value))
    put(dir, chunk, code)
    if (value === 'accepted') {
      assert.equal(checkMain(dir).chunk, chunk)
    } else assert.throws(() => checkMain(dir), /main-process gate/)
  })
}

test('rejects an accepted bundle whose policy decision is disconnected from the UI', async t => {
  const dir = temp(t)
  const code = await enabledBundle()
  for (const broken of [code.replace(/canOperate:!([\w$]+),\.\.\./, 'canOperate:$1,...'), code.replace('return"policy"', 'return"build"')]) {
    assert.notEqual(broken, code)
    put(dir, chunk, broken)
    assert.throws(() => checkMain(dir), /main-process gate/)
  }
})

test('actual ASAR rejects stale chunks, production metadata and release resources', async t => {
  const dir = temp(t)
  const source = join(dir, 'app')
  const archive = join(dir, 'app.asar')
  const enabled = await enabledBundle()
  put(source, chunk, enabled)
  put(source, 'out/main/index.js', 'entry')
  put(source, 'out/main/chunks/panel-other.js', 'unrelated panel')
  const main = checkMain(source)
  const meta = { name: 'kundive-acceptance', productName: 'KunDive Acceptance', kunAppFlavor: 'development',
    version: '1.2.3', main: './out/main/index.js' }
  async function pack() {
    put(source, 'package.json', JSON.stringify(meta))
    await writeArchive(source, archive)
    checkArchive(asar, archive, main, meta.version)
  }
  await pack()
  meta.kunAppFlavor = 'production'
  await assert.rejects(pack(), /production/)
  meta.kunAppFlavor = 'development'
  put(source, chunk, enabled + '/* old */')
  await assert.rejects(pack(), /Stale/)
  put(source, chunk, enabled)
  put(source, 'kun/dist/resources/github-app-client.json', '{}')
  await assert.rejects(pack(), /Release client/)
  put(source, 'out/main/chunks/panel-extra.js', enabled)
  assert.throws(() => checkMain(source), /one fresh/)
})

test('helper probe reads metadata only, and propagates a missing capability', () => {
  assert.throws(() => checkHelper('path with spaces.exe', { SystemRoot: 'Windows' }, (file, args, options) => {
    assert.match(file, /powershell\.exe$/)
    assert.equal(options.env.KUNDIVE_CHECK_HELPER, 'path with spaces.exe')
    const probe = Buffer.from(args.at(-1), 'base64').toString('utf16le')
    assert.match(probe, /ReflectionOnlyLoadFrom/)
    for (const name of ['Arm', 'Execute', 'Perform', 'Verified']) assert.ok(probe.includes(`GetMethod('${name}'`))
    throw Error('helper disabled')
  }), /helper disabled/)
})

test('reject unsupported hosts before staging or running commands', async () => {
  for (const [platform, arch] of [['linux', 'x64'], ['darwin', 'arm64'], ['win32', 'arm64']]) {
    await assert.rejects(build({ platform, arch, stage: assert.fail, run: assert.fail }), /Windows x64/)
  }
})

test('fresh, private build with one shared gate; ordinary outputs and previous successes survive failures', async t => {
  const enabled = await enabledBundle()
  const project = temp(t)
  put(project, 'dist/Kun.exe', 'ordinary')
  put(project, chunk, 'ordinary')
  put(project, helperPath, 'ordinary')
  const source = Object.freeze({ PATH: 'tools', KUN_DIST_DIR: 'dist', KUN_RELEASE_ENV: 'private',
    KUN_BUILD_KUNDIVE_M3: 'accepted', KUN_GITHUB_APP_RELEASE_ENABLED: '1', GH_TOKEN: 'private',
    CSC_LINK: 'private', NODE_OPTIONS: 'private', github_token: 'private', [gate]: '1' })
  assert.equal(buildEnvironment(source)[gate], undefined)
  let work, mode, calls
  const options = { ...settings, project, source, stage(_, dir) {
    work = dir
    calls = []
    put(dir, 'package.json', '{"version":"1.2.3"}')
    if (mode === 'stale') put(dir, helperPath, 'old')
  }, run(command, args, { cwd, env }) {
    assert.ok(!Object.values(env).includes('private'))
    assert.equal(env.KUN_GITHUB_APP_RELEASE_ENABLED, '0')
    assert.equal(env.KUN_BUILD_KUNDIVE_M3, undefined)
    assert.equal(env.KUN_DIST_DIR, undefined)
    if (command === '7z') return
    assert.equal(command, process.execPath)
    assert.equal(cwd, work)
    calls.push(args)
    if (args.at(-1) === 'build' || args.includes('--win')) {
      assert.equal(env[gate], 'accepted')
      assert.equal(env.KUN_FORCE_BUILD, '1')
      if (args.at(-1) === 'build') put(cwd, chunk, enabled)
      else {
        assert.deepEqual(args.slice(-5), ['--publish', 'never', '--win', 'nsis', '--x64'])
        put(cwd, helperPath, 'fresh')
        put(cwd, 'acceptance-dist/Kun-KunDive-Acceptance-1.2.3-win-x64.exe', 'installer')
      }
    } else assert.equal(env[gate], undefined)
  }, async verify({ installer }) {
    if (mode === 'disabled') throw Error('helper disabled')
    return { installerSha256: await sha256(installer) }
  } }
  const installer = await build(options)
  assert.deepEqual(calls.slice(0, 4).map(args => args.slice(1)), [
    ['ci', '--no-audit', '--no-fund'], ['run', 'ensure:electron'],
    ['run', 'check:windows-installer-syntax'], ['run', 'build']
  ])
  assert.equal(calls[4][2], 'scripts/kundive-windows-acceptance.config.cjs')
  assert.equal(calls[5][0], 'scripts/check-package-size.cjs')
  assert.ok(!existsSync(work))
  assert.equal(JSON.parse(readFileSync(join(dirname(installer), 'checks.json'))).installerSha256, await sha256(installer))
  mode = 'stale'
  await assert.rejects(build(options), /fresh beforePack/)
  assert.ok(!existsSync(work))
  mode = 'disabled'
  await assert.rejects(build(options), /helper disabled/)
  assert.ok(!existsSync(work))
  assert.equal(readdirSync(dirname(dirname(installer))).length, 1)
  assert.equal(readFileSync(installer, 'utf8'), 'installer')
  for (const file of ['dist/Kun.exe', chunk, helperPath]) assert.equal(readFileSync(join(project, file), 'utf8'), 'ordinary')
})

test('snapshot canonicalizes the checkout root but refuses redirected source directories', t => {
  const project = temp(t)
  const alias = join(temp(t), 'checkout')
  const target = temp(t)
  put(project, 'src/new.ts', 'current')
  symlinkSync(project, alias, 'junction')
  snapshot(alias, target, () => 'src/new.ts\0')
  assert.equal(readFileSync(join(target, 'src/new.ts'), 'utf8'), 'current')
  const external = temp(t)
  put(external, 'other.ts', 'unrelated')
  symlinkSync(external, join(project, 'src/redirect'), 'junction')
  assert.throws(() => snapshot(alias, target, () => 'src/redirect/other.ts\0'), /Unexpected source link/)
  assert.ok(!existsSync(join(target, 'src/redirect/other.ts')))
})

test('snapshot includes current sources, never prior outputs, local release env or clients', t => {
  const project = realpathSync(temp(t))
  const target = temp(t)
  const inputs = ['src/new.ts', 'native/kundive/windows/KunDive.csproj', 'scripts/before-pack.cjs',
    'resources/whisper/win32-x64/runner.json', 'package-lock.json', 'kun/package-lock.json']
  const excluded = ['dist/Kun.exe', '.cache/app-build.json', helperPath, 'out/main/index.js', 'kun/dist/old.js',
    'scripts/release.local.env', 'release.local.env', 'src/.env.local', 'kun/.npmrc', 'resources/native/stale.exe',
    'resources/bundled-skills/github-app-client.json', 'resources/whisper/linux-arm64/old', 'vendor/key.p12']
  const all = [...inputs, ...excluded]
  for (const file of all) put(project, file, 'current')
  snapshot(project, target, () => all.join('\0'))
  for (const file of inputs) assert.equal(readFileSync(join(target, file), 'utf8'), 'current')
  for (const file of excluded) assert.ok(!existsSync(join(target, file)), file)
})

test('verify the extracted x64 payload against unpacked, fresh helper and main before reporting hashes', async t => {
  const source = temp(t)
  const version = '1.2.3'
  put(source, chunk, await enabledBundle())
  put(source, 'out/main/index.js', 'entry')
  put(source, 'package.json', JSON.stringify({ name: 'kundive-acceptance', productName: 'KunDive Acceptance',
    version, kunAppFlavor: 'development', main: './out/main/index.js' }))
  const archive = join(temp(t), 'app.asar')
  await writeArchive(source, archive)
  async function inspect(mode) {
    const dir = temp(t)
    const unpacked = join(dir, 'acceptance-dist/win-unpacked')
    const installer = join(dir, 'installer.exe')
    put(dir, 'installer.exe', 'installer bytes')
    put(dir, helperPath, mode === 'stale' ? 'old' : 'current')
    const exe = Buffer.alloc(96)
    exe.writeUInt32LE(64, 60)
    exe.writeUInt32LE(0x4550, 64)
    exe.writeUInt16LE(mode === 'arm64' ? 0xaa64 : 0x8664, 68)
    put(unpacked, 'KunDive Acceptance.exe', exe)
    put(unpacked, 'resources/app.asar', readFileSync(archive))
    put(unpacked, 'resources/native/kundive-helper.exe', 'current')
    let probes = 0
    const hashes = await checkInstaller({ root: dir, main: checkMain(source), version, installer, asar,
      env: { SystemRoot: 'Windows' }, run(command, args) {
        if (command !== '7z') {
          assert.match(command, /powershell\.exe$/)
          probes++
          return
        }
        if (args[3] === installer) return
        assert.ok(args[3].endsWith(join('$PLUGINSDIR', 'app-64.7z')))
        const destination = args[2].slice(2)
        for (const file of args.slice(4)) put(destination, file, readFileSync(join(unpacked, file)))
        if (mode === 'mixed') put(destination, 'resources/native/kundive-helper.exe', 'different')
      } })
    assert.equal(probes, 1)
    assert.equal(hashes.helperSha256, await sha256(join(dir, helperPath)))
    assert.equal(hashes.installerSha256, await sha256(installer))
  }
  await inspect('valid')
  await assert.rejects(inspect('arm64'), /x64 Electron/)
  await assert.rejects(inspect('mixed'), /Installer mismatch/)
  await assert.rejects(inspect('stale'), /Stale helper/)
})

test('CI acceptance is opt-in and cannot publish or upload', () => {
  const text = read('.github/workflows/kundive-windows.yml')
  const workflow = require('yaml').parse(text)
  assert.equal(workflow.on.workflow_dispatch.inputs.acceptance.default, false)
  const steps = workflow.jobs.windows.steps.filter(step => step.run === 'node scripts/build-kundive-windows-acceptance.cjs')
  assert.deepEqual(steps.map(step => step.if), ["github.event_name == 'workflow_dispatch' && inputs.acceptance == true"])
  assert.doesNotMatch(text, /upload-artifact|secrets\.|contents: write|KUN_BUILD_KUNDIVE_WINDOWS|npm publish/)
})
