'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { createReadStream, existsSync, readFileSync, readdirSync } = require('node:fs')
const { createRequire } = require('node:module')
const { join } = require('node:path')

// Inspect the actual Vite/esbuild emission, not a marker derived from the same
// environment as the builder. Fail closed if the controller or optimizer changes.
function checkController(code, platform) {
  const expected = platform === 'darwin' ? '10' : '01'
  const gates = [...code.matchAll(/function ([\w$]+)\(([\w$]+)\)\{const ([\w$]+)=\2\.agents\.kun;if\(!\(process\.platform==="win32"\?!([01]):process\.platform==="darwin"&&!0&&!([01])\)\|\|![\w$]+\.isPackaged\)return"build";if\(\3\.sandboxMode!=="danger-full-access"\|\|!\["always","on-request","untrusted","auto"\]\.includes\(\3\.approvalPolicy\)\)return"policy"\}/g)]
  // The UI must consume this exact decision, not an unrelated flag. The
  // function returns a reason when blocked, and undefined when permitted.
  const bindings = [...code.matchAll(/(?:const |,)([\w$]+)=([\w$]+)\([\w$]+\)\?\?await ([\w$]+)\([\w$]+\),[\w$]+=\{canOperate:!\1,\.\.\.\1\?\{operationBlock:\1\}/g)]
  const probes = [...code.matchAll(/async function ([\w$]+)\([\w$]+\)\{if\(process\.platform!=="darwin"\)return;[^{}]*\.canOperate\(\)\.catch\(\(\)=>!1\);[^{}]+return"helper"\}/g)]
  assert.ok(gates.length === 1 && gates[0][4] + gates[0][5] === expected &&
    bindings.length === 1 && bindings[0][2] === gates[0][1] && probes.length === 1 && bindings[0][3] === probes[0][1],
    `Missing or ambiguous accepted KunDive ${platform} main-process gate`)
}

// Other dynamically imported panels can share the same Rollup basename.
function controller(files, read, platform) {
  const candidates = files.filter(name => /^out\/main\/chunks\/panel[\w-]*\.js$/.test(name.replaceAll('\\', '/')))
    .map(chunk => ({ chunk, bytes: read(chunk) })).filter(({ bytes }) => bytes.includes('canOperate:'))
  assert.equal(candidates.length, 1, 'Expected one fresh KunDive panel chunk')
  checkController(candidates[0].bytes.toString(), platform)
  return candidates[0]
}

function checkMain(root, platform = 'win32') {
  const dir = join('out/main/chunks')
  const files = readdirSync(join(root, dir)).map(name => join(dir, name))
  return controller(files, file => readFileSync(join(root, file)), platform)
}

function checkArchive(asar, archive, main, version, platform = 'win32') {
  asar.uncache(archive)
  try {
    const metadata = JSON.parse(asar.extractFile(archive, 'package.json'))
    assert.equal(metadata.name, 'kundive-acceptance')
    assert.equal(metadata.productName, 'KunDive Acceptance')
    assert.equal(metadata.kunAppFlavor, 'development')
    assert.equal(metadata.version, version)
    assert.equal(metadata.main, './out/main/index.js')
    const files = asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''))
    assert.ok(!files.some(name => /(?:^|\/)(?:github-app|gmail-native)-client\.json$/i.test(name)),
      'Release client resource in acceptance package')
    const packed = controller(files, file => asar.extractFile(archive, join(file)), platform)
    assert.equal(packed.chunk, main.chunk.replaceAll('\\', '/'))
    assert.ok(packed.bytes.equals(main.bytes), 'Stale packaged KunDive main chunk')
    assert.ok(asar.extractFile(archive, join(metadata.main)).length > 0, 'Empty main entry')
  } finally { asar.uncache(archive) }
}

// Reflection-only load on Windows PowerShell 5.1: neither start the helper nor
// make a desktop request. These private methods exist only inside the C# #if.
function checkHelper(path, env, run = execFileSync) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $assembly = [Reflection.Assembly]::ReflectionOnlyLoadFrom($env:KUNDIVE_CHECK_HELPER)
    foreach ($ref in $assembly.GetReferencedAssemblies()) {
      [void][Reflection.Assembly]::ReflectionOnlyLoad($ref.FullName)
    }
    $flags = [Reflection.BindingFlags]'Instance,NonPublic,DeclaredOnly'
    $session = $assembly.GetType('KunDive.DesktopSession', $true)
    $control = $assembly.GetType('KunDive.DesktopControl', $true)
    if (!$session.GetMethod('Arm', $flags) -or !$session.GetMethod('Execute', $flags) -or
        !$control.GetMethod('Perform', $flags) -or !$control.GetMethod('Verified', $flags)) {
      throw 'KunDive helper lacks accepted Windows operation methods'
    }`
  run(join(env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { env: { ...env, KUNDIVE_CHECK_HELPER: path }, stdio: 'inherit' })
}

async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

function loadAsar(root) {
  const builder = createRequire(join(root, 'node_modules/electron-builder/package.json'))
  return createRequire(builder.resolve('app-builder-lib/package.json'))('@electron/asar')
}

async function checkInstaller({ root, installer, main, version, env, run = execFileSync, asar = loadAsar(root) }) {
  const unpacked = join(root, 'acceptance-dist/win-unpacked')
  const container = join(root, 'nsis-container')
  const extracted = join(root, 'nsis-application')
  assert.ok(!existsSync(container) && !existsSync(extracted), 'Refusing stale installer extraction')
  const helper = 'resources/native/kundive-helper.exe'
  const archive = 'resources/app.asar'
  const exe = 'KunDive Acceptance.exe'
  // Full 7-Zip (not 7za) understands the outer NSIS container.
  const options = { cwd: root, env, stdio: 'inherit' }
  run('7z', ['x', '-y', `-o${container}`, installer, '$PLUGINSDIR/app-64.7z'], options)
  run('7z', ['x', '-y', `-o${extracted}`, join(container, '$PLUGINSDIR/app-64.7z'), exe, archive, helper], options)
  for (const file of [exe, archive, helper]) {
    assert.equal(await sha256(join(extracted, file)), await sha256(join(unpacked, file)), `Installer mismatch: ${file}`)
  }
  const app = readFileSync(join(extracted, exe))
  const pe = app.readUInt32LE(0x3c)
  assert.ok(app.readUInt32LE(pe) === 0x4550 && app.readUInt16LE(pe + 4) === 0x8664, 'Expected x64 Electron')
  assert.ok(!existsSync(join(unpacked, 'resources/app-update.yml')), 'Unexpected updater feed')
  checkArchive(asar, join(extracted, archive), main, version)
  const packaged = join(extracted, helper)
  const helperHash = await sha256(packaged)
  assert.equal(helperHash, await sha256(join(root, '.cache/kundive-native/x64/kundive-helper.exe')), 'Stale helper')
  checkHelper(packaged, env, run)
  return { main: main.chunk, mainSha256: createHash('sha256').update(main.bytes).digest('hex'),
    helperSha256: helperHash, installerSha256: await sha256(installer) }
}

module.exports = { checkMain, checkArchive, checkHelper, checkInstaller, sha256 }
