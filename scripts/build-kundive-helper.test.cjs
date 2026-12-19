'use strict'

const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')
const { runInNewContext } = require('node:vm')
const { copyFiles, getFileMatchers } = require('app-builder-lib/out/fileMatcher.js')
const { expandMacro } = require('app-builder-lib/out/util/macroExpander.js')
const { buildKundiveHelper } = require('./build-kundive-helper.cjs')

// Evaluate the real config without reading publisher files or the host's signing environment.
function configFor(platform) {
  const module = {}
  runInNewContext(readFileSync(join(__dirname, '../electron-builder.config.cjs'), 'utf8'), {
    module, __dirname: join(__dirname, '..'), process: { platform, env: {} },
    require(id) {
      if (id === 'node:fs') return { existsSync: () => false }
      if (id === './scripts/mac-signing-policy.cjs') return { macSigningEnabled: () => true }
      return require(id.replace(/^\.\/scripts\//, './'))
    }
  })
  return module.exports
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'kundive build '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const src = join(root, 'native/kundive/product')
  mkdirSync(src, { recursive: true })
  for (const file of ['Session.swift', 'Helper.swift', 'ignored.txt', '../Probe.swift']) writeFileSync(join(src, file), '')
  return { root, src }
}

for (const [arch, cpu] of [['arm64', 'arm64'], ['x64', 'x86_64']]) {
  test(`builds and stages only the requested ${arch} slice at the signed app path`, async t => {
    const { root, src } = fixture(t)
    const config = configFor('darwin')
    const calls = []
    const output = buildKundiveHelper({ root, platform: 'darwin', arch, run(cmd, args) {
      assert.equal(cmd, 'xcrun')
      calls.push(args)
      if (args[0] !== 'swiftc') return
      assert.deepEqual(args.slice(4, 11), ['-Xlinker', '-sectcreate', '-Xlinker', '__TEXT',
        '-Xlinker', '__info_plist', '-Xlinker'])
      const plist = readFileSync(args[11], 'utf8')
      for (const key of ['NSMicrophoneUsageDescription', 'NSSpeechRecognitionUsageDescription']) {
        const purpose = config.mac.extendInfo[key]
        assert.ok(purpose.trim().length > 0)
        assert.ok(plist.includes(`<key>${key}</key><string>${purpose}</string>`))
      }
      writeFileSync(args.at(-1), cpu)
    } })
    const [compile, verify] = calls
    assert.deepEqual(compile.slice(0, 4), ['swiftc', '-parse-as-library', '-target', `${cpu}-apple-macosx13.0`])
    assert.deepEqual(compile.filter(arg => arg.endsWith('.swift')), [join(src, 'Helper.swift'), join(src, 'Session.swift')])
    assert.ok(!compile.includes('KUNDIVE_M3_ACCEPTED'))
    assert.equal(compile.at(-2), '-o')
    assert.deepEqual(verify, ['lipo', compile.at(-1), '-verify_arch', cpu])
    assert.equal(calls.length, 2)
    if (process.platform !== 'win32') assert.equal(statSync(output).mode & 0o777, 0o755)

    const app = join(root, 'Kun.app')
    const resources = join(app, 'Contents/Resources')
    const matchers = getFileMatchers(config, 'extraResources', resources, {
      defaultSrc: root, globalOutDir: join(root, 'dist'), customBuildOptions: config.mac,
      macroExpander: text => expandMacro(text, arch, {})
    }).filter(matcher => matcher.from === output)
    assert.equal(matchers.length, 1)
    await copyFiles(matchers, null, false)
    assert.equal(readFileSync(join(resources, 'native/kundive-helper'), 'utf8'), cpu)
    assert.ok(config.mac.binaries.includes('Contents/Resources/native/kundive-helper'))
    assert.equal(config.mac.forceCodeSigning, true)
  })
}

test('only the accepted packaging path compiles the operation capability', t => {
  const { root } = fixture(t)
  buildKundiveHelper({ root, platform: 'darwin', arch: 'arm64', accepted: true, run(_, args) {
    if (args[0] !== 'swiftc') return
    assert.deepEqual(args.slice(args.indexOf('-D'), args.indexOf('-D') + 2), ['-D', 'KUNDIVE_M3_ACCEPTED'])
    writeFileSync(args.at(-1), 'test')
  } })
})

test('failed architecture check cannot publish a partial executable', t => {
  const { root } = fixture(t)
  assert.throws(() => buildKundiveHelper({ root, platform: 'darwin', arch: 'arm64', run(_, args) {
    if (args[0] === 'swiftc') writeFileSync(args.at(-1), 'partial')
    else throw new Error('wrong architecture')
  } }), /wrong architecture/)
  assert.deepEqual(readdirSync(join(root, '.cache/kundive-native/arm64')), [])
  assert.throws(() => buildKundiveHelper({ root, platform: 'darwin', arch: 'ia32' }), /Unsupported/)
})

test('Linux neither touches sources nor packages the helper', () => {
  for (const platform of ['linux']) {
    assert.equal(buildKundiveHelper({ platform, root: '/missing', run: assert.fail }), undefined)
    const config = configFor(platform)
    assert.doesNotMatch(JSON.stringify([config.extraResources, config.linux]), /kundive-helper/)
  }
})

for (const arch of ['x64', 'arm64']) {
  test(`Windows ${arch} stages the managed helper and keeps operation approval a build-time choice`, async t => {
    const { root } = fixture(t)
    const config = configFor('win32')
    const bytes = Buffer.alloc(96)
    bytes.write('MZ')
    bytes.writeUInt32LE(64, 0x3c)
    bytes.writeUInt32LE(0x4550, 64)
    function build(accepted, corrupt = false) {
      return buildKundiveHelper({ root, arch, platform: 'win32', accepted, run(command, args) {
        assert.equal(command, 'dotnet')
        assert.deepEqual(args.slice(0, 4), ['build', join(root, 'native/kundive/windows/KunDive.csproj'), '--configuration', 'Release'])
        assert.ok(args.includes(`-p:KundiveAccepted=${accepted}`))
        const output = args[args.indexOf('--output') + 1]
        mkdirSync(output, { recursive: true })
        writeFileSync(join(output, 'kundive-helper.exe'), corrupt ? 'partial' : bytes)
        writeFileSync(join(output, 'kundive-helper.pdb'), 'developer symbols')
      } })
    }
    const output = build(false)
    assert.equal(output, join(root, '.cache/kundive-native', arch, 'kundive-helper.exe'))
    assert.throws(() => build(true, true), /Invalid KunDive Windows executable/)
    assert.deepEqual(readFileSync(output), bytes)
    assert.equal(build(true), output)
    const app = join(root, 'Kun')
    const resources = join(app, 'resources')
    const matchers = getFileMatchers(config, 'extraResources', resources, {
      defaultSrc: root, globalOutDir: join(root, 'dist'), customBuildOptions: config.win,
      macroExpander: text => expandMacro(text, arch, {})
    }).filter(matcher => matcher.from === output)
    assert.equal(matchers.length, 1)
    await copyFiles(matchers, null, false)
    assert.deepEqual(readdirSync(join(resources, 'native')), ['kundive-helper.exe'])
    assert.deepEqual(readFileSync(join(resources, 'native/kundive-helper.exe')), bytes)
  })
}
