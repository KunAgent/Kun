'use strict'

// Local supervised acceptance only. No installers, automatic launches, publishing,
// Developer ID credentials, user configuration or writes into production outputs.
const assert = require('node:assert/strict')
const { execFile, execFileSync } = require('node:child_process')
const { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { snapshot } = require('./build-kundive-windows-acceptance.cjs')
const { checkMain, checkArchive, sha256 } = require('./check-kundive-windows-acceptance.cjs')
const product = 'KunDive Acceptance'
const bundleId = 'com.xingyuzhong.deepseekgui.kundive.acceptance'

function buildEnvironment(source, root) {
  return {
    HOME: source.HOME, PATH: source.PATH, TMPDIR: source.TMPDIR, LANG: 'en_US.UTF-8',
    npm_config_userconfig: join(root, 'empty.npmrc'), npm_config_audit: 'false', npm_config_fund: 'false',
    KUN_BUILD_KUNDIVE_M3: 'accepted', KUN_APP_FLAVOR: 'development', KUN_FORCE_BUILD: '1',
    KUN_GITHUB_APP_RELEASE_ENABLED: '0', KUN_GMAIL_RELEASE_ENABLED: '0',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false', KUN_MAC_ALLOW_ADHOC: '1'
  }
}

function stage(project, root, arch, env) {
  snapshot(project, root)
  writeFileSync(env.npm_config_userconfig, '', { flag: 'wx' })
  // Copy installed dependencies into the snapshot, preserving *relative* workspace
  // symlinks. APFS copy-on-write means native rebuilds cannot mutate the checkout.
  const copy = file => {
    assert.ok(lstatSync(join(project, file)).isDirectory(), `Expected local dependencies: ${file}`)
    const target = join(root, file)
    assert.ok(!existsSync(target), `Unexpected build input: ${file}`)
    mkdirSync(dirname(target), { recursive: true })
    execFileSync('/bin/cp', ['-cRP', join(project, file), target], { env })
  }
  copy('node_modules')
  copy('kun/node_modules')
  for (const name of readdirSync(join(root, 'packages'))) {
    const file = join('packages', name, 'node_modules')
    if (existsSync(join(project, file))) copy(file)
  }
  for (const path of ['resources/officecli/current', `resources/whisper/darwin-${arch}`]) {
    if (existsSync(join(project, path))) copy(path)
  }
}

async function probeHelper(file, run = execFile) {
  // Mirror the desktop pipe. Closing stdin immediately after writing the
  // request can trip the Swift parent-disconnect watchdog before the reply.
  // Allow a cold first launch after signing, then require the normal deadline.
  for (const timeout of [30_000, 10_000]) {
    const output = await new Promise((resolve, reject) => {
      const child = run(file, [], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8',
        timeout, maxBuffer: 4096, killSignal: 'SIGKILL' }, (error, stdout) => error ? reject(error) : resolve(stdout))
      child.stdin.on('error', reject)
      child.stdout.on('data', chunk => {
        if (chunk.includes('\n') && !child.stdin.writableEnded) child.stdin.end()
      })
      child.stdin.write('{"id":1,"op":"ping"}\n')
    })
    assert.deepEqual(JSON.parse(output), { id: 1, ok: true, result: { version: 2, canOperate: true } },
      'Packaged Swift helper does not confirm supervised operation')
  }
}

// This entry is added to the temporary build only. Static imports run in
// source order, so modules computing default paths see the private home.
const firstImport = "import './kundive-profile.mjs';\n"
function stageProfile(root) {
  const main = join(root, 'out/main')
  const entry = join(main, 'index.js')
  writeFileSync(join(main, 'kundive-profile.mjs'), readFileSync(join(root, 'scripts/kundive-macos-acceptance-profile.mjs')), { flag: 'wx' })
  writeFileSync(entry, firstImport + readFileSync(entry, 'utf8'))
}

function checkProfile(asar, archive) {
  const entry = asar.extractFile(archive, 'out/main/index.js').toString('utf8')
  assert.ok(entry.startsWith(firstImport) && entry.length > firstImport.length, 'Missing isolated profile entry')
  assert.ok(asar.extractFile(archive, 'out/main/kundive-profile.mjs').equals(
    readFileSync(join(__dirname, 'kundive-macos-acceptance-profile.mjs'))), 'Unexpected isolated profile bootstrap')
}

// A separate ordinary window (not a child of the desktop or of its helper).
// Compile and verify only. Opening either application is always a user action.
function buildDraft(result, arch, run) {
  const name = 'KunDive Draft'
  const app = join(result, name + '.app')
  const contents = join(app, 'Contents')
  const binary = join(contents, 'MacOS', name)
  const cpu = arch === 'x64' ? 'x86_64' : arch
  mkdirSync(dirname(binary), { recursive: true })
  writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.xingyuzhong.deepseekgui.kundive.draft</string>
<key>CFBundleName</key><string>${name}</string>
<key>CFBundleExecutable</key><string>${name}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
</dict></plist>`, { flag: 'wx' })
  run('/usr/bin/plutil', ['-lint', join(contents, 'Info.plist')])
  run('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-target', `${cpu}-apple-macos13.0`,
    'native/kundive/fixture/main.swift', '-o', binary])
  run('/usr/bin/lipo', [binary, '-verify_arch', cpu])
  run('/usr/bin/codesign', ['--force', '--sign', '-', app])
  run('/usr/bin/codesign', ['--verify', '--strict', app])
  return binary
}

async function verify(app, main, version, arch) {
  const resources = join(app, 'Contents/Resources')
  const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-',
    join(app, 'Contents/Info.plist')], { encoding: 'utf8' }))
  assert.equal(plist.CFBundleIdentifier, bundleId)
  assert.equal(plist.CFBundleExecutable, product)
  assert.ok(plist.NSMicrophoneUsageDescription && plist.NSSpeechRecognitionUsageDescription)
  assert.ok(!plist.CFBundleURLTypes?.length && !existsSync(join(resources, 'app-update.yml')))
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  const archive = join(resources, 'app.asar')
  const helper = join(resources, 'native/kundive-helper')
  assert.ok(lstatSync(helper).isFile())
  execFileSync('/usr/bin/lipo', [helper, '-verify_arch', arch === 'x64' ? 'x86_64' : arch])
  const asar = require('@electron/asar')
  checkArchive(asar, archive, main, version, 'darwin')
  checkProfile(asar, archive)
  await probeHelper(helper)
  return { version, arch, bundleId, signature: 'ad-hoc', main: main.chunk,
    asarSha256: await sha256(archive), helperSha256: await sha256(helper) }
}

async function build() {
  const arch = process.arch
  assert.ok(process.platform === 'darwin' && ['arm64', 'x64'].includes(arch), 'Requires a macOS build host')
  const project = realpathSync(join(__dirname, '..'))
  const root = mkdtempSync(join(tmpdir(), 'kd-mac-'))
  try {
    const env = buildEnvironment(process.env, root)
    stage(project, root, arch, env)
    const run = (file, args) => execFileSync(file, args, { cwd: root, env, stdio: 'inherit' })
    const { version } = JSON.parse(readFileSync(join(root, 'package.json')))
    run('npm', ['run', 'build:app'])
    stageProfile(root)
    const main = checkMain(root, 'darwin')
    run(process.execPath, ['node_modules/electron-builder/cli.js', '--config', 'scripts/kundive-macos-acceptance.config.cjs',
      '--publish', 'never', '--mac', 'dir', `--${arch}`])
    const source = join(root, 'acceptance-dist', arch === 'arm64' ? 'mac-arm64' : 'mac', `${product}.app`)
    const output = join(project, '.cache/kundive-macos-acceptance')
    for (const dir of [dirname(output), output]) {
      mkdirSync(dir, { recursive: true })
      assert.ok(lstatSync(dir).isDirectory(), `Refusing redirected output: ${dir}`)
    }
    const result = mkdtempSync(join(output, 'local-'))
    try {
      const app = join(result, `${product}.app`)
      run('/usr/bin/ditto', [source, app])
      const checks = await verify(app, main, version, arch)
      checks.draftSha256 = await sha256(buildDraft(result, arch, run))
      writeFileSync(join(result, 'checks.json'), JSON.stringify(checks, null, 2) + '\n', { flag: 'wx' })
      return app
    } catch (error) {
      rmSync(result, { recursive: true, force: true })
      throw error
    }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }) }
}

module.exports = { build, buildEnvironment, checkProfile, probeHelper, stageProfile }
if (require.main === module) {
  if (process.argv.length !== 2) throw new Error('Usage: node scripts/build-kundive-macos-acceptance.cjs')
  build().then(path => console.log(`[KunDive] Verified local ad-hoc app: ${path}`))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
}
