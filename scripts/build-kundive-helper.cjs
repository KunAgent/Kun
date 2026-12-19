'use strict'

const { execFileSync } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  renameSync, rmSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

// Both the responsible app and the unbundled Swift client carry these keys.
const speechUsage = {
  NSMicrophoneUsageDescription: 'Kun uses the microphone for voice-to-text input.',
  NSSpeechRecognitionUsageDescription: 'KunDive transcribes your spoken instructions. macOS may send audio to Apple when on-device recognition is unavailable.'
}

function helperPlist() {
  const entries = { CFBundleIdentifier: 'com.xingyuzhong.deepseekgui.kundive-helper',
    CFBundleName: 'KunDive', CFBundleExecutable: 'kundive-helper', ...speechUsage }
  return '<plist version="1.0"><dict>' + Object.entries(entries).map(([key, value]) =>
    `<key>${key}</key><string>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</string>`
  ).join('') + '</dict></plist>'
}

// Development builds the host slice. beforePack requests the target slice, which
// may differ from the host; simultaneous arm64/x64 builds never share an output.
function buildKundiveHelper({ root = join(__dirname, '..'), arch = process.arch,
  platform = process.platform, accepted = false, run = execFileSync,
  dir = join(root, '.cache/kundive-native', arch) } = {}) {
  if (platform !== 'darwin' && platform !== 'win32') return
  if (arch !== 'arm64' && arch !== 'x64') throw new Error(`Unsupported kundive architecture: ${arch}`)
  if (platform === 'win32') {
    // Build a framework-only AnyCPU executable. No SDK, restore or PowerShell
    // invocation is required on the user's machine when starting Kun.
    const project = join(root, 'native/kundive/windows/KunDive.csproj')
    mkdirSync(dir, { recursive: true })
    const staging = mkdtempSync(join(dir, 'build-'))
    const target = join(dir, 'kundive-helper.exe')
    try {
      const output = join(staging, 'out')
      run('dotnet', ['build', project, '--configuration', 'Release', '--nologo', '--output', output,
        `-p:BaseIntermediateOutputPath=${join(staging, 'obj').replaceAll('\\', '/')}/`,
        `-p:KundiveAccepted=${accepted ? 'true' : 'false'}`], { stdio: 'inherit' })
      const built = join(output, 'kundive-helper.exe')
      const bytes = readFileSync(built)
      if (bytes.length < 64 || bytes.toString('ascii', 0, 2) !== 'MZ' ||
          bytes.readUInt32LE(bytes.readUInt32LE(0x3c)) !== 0x4550) throw new Error('Invalid KunDive Windows executable')
      renameSync(built, target)
      return target
    } finally { rmSync(staging, { recursive: true, force: true }) }
  }
  const cpu = arch === 'x64' ? 'x86_64' : 'arm64'
  const source = join(root, 'native/kundive/product')
  const files = readdirSync(source, { withFileTypes: true })
    .filter(file => file.isFile() && file.name.endsWith('.swift'))
    .map(file => join(source, file.name)).sort()
  if (!files.length) throw new Error('Missing kundive product sources')

  mkdirSync(dir, { recursive: true })
  const output = join(dir, 'kundive-helper')
  const temporary = `${output}.${randomUUID()}`
  const plist = `${temporary}.plist`
  try {
    writeFileSync(plist, helperPlist(), { flag: 'wx' })
    run('xcrun', ['swiftc', '-parse-as-library', '-target', `${cpu}-apple-macosx13.0`,
      '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', plist,
      '-module-cache-path', join(dir, 'modules'), '-O', ...(accepted ? ['-D', 'KUNDIVE_M3_ACCEPTED'] : []), ...files, '-o', temporary], { stdio: 'inherit' })
    run('xcrun', ['lipo', temporary, '-verify_arch', cpu], { stdio: 'inherit' })
    chmodSync(temporary, 0o755)
    renameSync(temporary, output)
    return output
  } finally {
    rmSync(temporary, { force: true })
    rmSync(plist, { force: true })
  }
}

// Stock Electron.app lacks NSSpeechRecognitionUsageDescription. Give local
// launches their own identity and never modify node_modules or a live bundle.
function developmentElectron(cache = join(__dirname, '../.cache/kundive-native', process.arch)) {
  const source = resolve(require('electron'), '../../..')
  const info = 'Contents/Info.plist'
  const values = { CFBundleIdentifier: 'local.kun.electron.dev', CFBundleDisplayName: 'Kun Dev', ...speechUsage }
  const key = createHash('sha256').update(readFileSync(join(source, info)))
    .update(JSON.stringify(values)).digest('hex').slice(0, 16)
  const bundle = join(cache, key, 'Electron.app')
  const executable = join(bundle, 'Contents/MacOS/Electron')
  if (!existsSync(executable)) {
    mkdirSync(join(cache, key), { recursive: true })
    const staging = mkdtempSync(join(cache, 'stage-'))
    const copy = join(staging, 'Electron.app')
    try {
      execFileSync('/usr/bin/ditto', [source, copy])
      for (const [name, value] of Object.entries(values)) {
        execFileSync('/usr/bin/plutil', ['-replace', name, '-string', value, join(copy, info)])
      }
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', copy])
      try { renameSync(copy, bundle) } catch (error) {
        if (!existsSync(executable)) throw error // Another launch may have published first.
      }
    } finally { rmSync(staging, { recursive: true, force: true }) }
  }
  return executable
}

module.exports = { buildKundiveHelper, developmentElectron, speechUsage }
if (require.main === module) buildKundiveHelper()
