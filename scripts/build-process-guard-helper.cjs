'use strict'
const { execFileSync, spawnSync } = require('node:child_process')
const { chmodSync, mkdirSync } = require('node:fs')
const { resolve } = require('node:path')

function commandAvailable(command) {
  return spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0
}

function selectLinuxCompiler(options = {}) {
  const hostArch = options.hostArch ?? process.arch
  const targetArch = (options.targetArch ?? process.env.KUN_LINUX_BUILD_ARCH ?? '').trim() || hostArch
  if (targetArch !== 'x64' && targetArch !== 'arm64') {
    throw new Error(`Unsupported Linux target architecture for owned-process-guard: ${targetArch}`)
  }
  const hasCommand = options.hasCommand ?? commandAvailable
  const explicitCc = (options.cc ?? process.env.CC ?? '').trim()
  if (explicitCc) return { command: explicitCc, extraArgs: [], targetArch }
  if (targetArch !== hostArch) {
    const crossGcc = targetArch === 'arm64' ? 'aarch64-linux-gnu-gcc' : 'x86_64-linux-gnu-gcc'
    if (hasCommand(crossGcc)) return { command: crossGcc, extraArgs: [], targetArch }
    const clangTarget = targetArch === 'arm64' ? 'aarch64-linux-gnu' : 'x86_64-linux-gnu'
    if (hasCommand('clang')) return { command: 'clang', extraArgs: [`--target=${clangTarget}`], targetArch }
    return null
  }
  for (const candidate of ['gcc', 'cc', 'clang']) {
    if (hasCommand(candidate)) return { command: candidate, extraArgs: [], targetArch }
  }
  return null
}

function buildProcessGuardHelper(options = {}) {
  const platform = options.platform ?? process.platform
  const optional = options.optional ?? process.argv.includes('--optional')
  const root = options.root ?? resolve(__dirname, '..')
  const source = resolve(root, 'native/process-guard/owned-process-guard.c')
  const outputDir = resolve(root, 'resources/native')
  const output = resolve(outputDir, 'owned-process-guard')

  if (platform === 'darwin') {
    const cache = resolve(root, '.cache/process-guard-native')
    mkdirSync(cache, { recursive: true })
    mkdirSync(outputDir, { recursive: true })
    const inputs = ['arm64', 'x86_64'].map((arch) => {
      const slice = resolve(cache, `owned-process-guard-${arch}`)
      execFileSync('xcrun', [
        'clang', '-arch', arch, '-mmacosx-version-min=13.0',
        '-O2', '-Wall', '-Wextra', '-Werror',
        source, '-o', slice
      ], { stdio: 'inherit' })
      return slice
    })
    execFileSync('xcrun', ['lipo', '-create', ...inputs, '-output', output], { stdio: 'inherit' })
    chmodSync(output, 0o755)
    return
  }

  if (platform === 'linux') {
    const compiler = selectLinuxCompiler()
    if (!compiler) {
      const targetArch = (process.env.KUN_LINUX_BUILD_ARCH || '').trim() || process.arch
      const message =
        `[process-guard] No C compiler found for Linux ${targetArch} ` +
        '(install build-essential/gcc, or set CC); falling back to JS guard in dev mode.'
      if (optional) {
        console.warn(message)
        return
      }
      throw new Error(message.replace('; falling back to JS guard in dev mode.', '.'))
    }
    mkdirSync(outputDir, { recursive: true })
    execFileSync(compiler.command, [
      ...compiler.extraArgs,
      '-O2', '-Wall', '-Wextra', '-Werror', '-s',
      source, '-o', output
    ], { stdio: 'inherit' })
    chmodSync(output, 0o755)
  }
}

module.exports = { buildProcessGuardHelper, selectLinuxCompiler }
if (require.main === module) buildProcessGuardHelper()
