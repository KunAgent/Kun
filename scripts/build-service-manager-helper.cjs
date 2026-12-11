'use strict'
const { execFileSync, spawnSync } = require('node:child_process')
const { accessSync, chmodSync, constants, copyFileSync, mkdirSync } = require('node:fs')
const { homedir } = require('node:os')
const { join, resolve } = require('node:path')

function isExecutable(filePath) {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function resolveCargoBinary(options = {}) {
  const env = options.env ?? process.env
  const explicit = (env.CARGO ?? '').trim()
  if (explicit) return isExecutable(explicit) ? explicit : null
  if (spawnSync('cargo', ['--version'], { stdio: 'ignore' }).status === 0) return 'cargo'
  const homeCargo = join(options.homeDir ?? homedir(), '.cargo', 'bin', 'cargo')
  return isExecutable(homeCargo) ? homeCargo : null
}

function buildServiceManagerHelper(options = {}) {
  const platform = options.platform ?? process.platform
  const optional = options.optional ?? process.argv.includes('--optional')
  const universal = options.universal ?? process.argv.includes('--universal')
  const root = options.root ?? resolve(__dirname, '..')
  if (platform !== 'darwin' && platform !== 'linux') return

  const cargo = resolveCargoBinary(options)
  if (!cargo) {
    const setup = 'Install Rust via rustup or set CARGO to an executable Cargo path.'
    if (optional) {
      console.warn(`[service-manager] Cargo not found; skipping the native helper. ${setup}`)
      return
    }
    throw new Error(`[service-manager] Cargo is required to build the bundled kun-service-manager helper. ${setup}`)
  }

  const manifest = resolve(root, 'native/service-manager/Cargo.toml')
  const targetDir = resolve(root, '.cache/service-manager-native')
  const outputDir = resolve(root, 'resources/native')
  const output = resolve(outputDir, 'kun-service-manager')
  mkdirSync(targetDir, { recursive: true })
  mkdirSync(outputDir, { recursive: true })

  const env = { ...process.env, ...(options.env ?? {}) }
  if (cargo !== 'cargo') {
    const cargoDir = resolve(cargo, '..')
    env.PATH = env.PATH ? `${cargoDir}:${env.PATH}` : cargoDir
  }

  if (platform === 'darwin' && universal) {
    env.MACOSX_DEPLOYMENT_TARGET ||= '13.0'
    const targets = ['aarch64-apple-darwin', 'x86_64-apple-darwin']
    const slices = targets.map((target) => {
      execFileSync(cargo, [
        'build', '--release', '--locked', '--offline',
        '--manifest-path', manifest,
        '--target-dir', targetDir,
        '--target', target
      ], { stdio: 'inherit', env })
      return resolve(targetDir, target, 'release', 'kun-service-manager')
    })
    execFileSync('xcrun', ['lipo', '-create', ...slices, '-output', output], { stdio: 'inherit' })
    chmodSync(output, 0o755)
    return output
  }

  const arch = platform === 'linux' ? (env.KUN_LINUX_BUILD_ARCH || process.arch) : process.arch
  if (arch !== 'arm64' && arch !== 'x64') throw new Error(`[service-manager] Unsupported architecture: ${arch}`)
  const cpu = arch === 'arm64' ? 'aarch64' : 'x86_64'
  const target = env.CARGO_BUILD_TARGET || `${cpu}-${platform === 'darwin' ? 'apple-darwin' : 'unknown-linux-gnu'}`
  if (!target.startsWith(`${cpu}-`)) throw new Error(`[service-manager] Cargo target ${target} does not match ${arch}`)
  execFileSync(cargo, [
    'build', '--release', '--locked', '--offline',
    '--manifest-path', manifest,
    '--target-dir', targetDir, '--target', target
  ], { stdio: 'inherit', env })
  copyFileSync(resolve(targetDir, target, 'release', 'kun-service-manager'), output)
  chmodSync(output, 0o755)
  return output
}

module.exports = { buildServiceManagerHelper, resolveCargoBinary }
if (require.main === module) buildServiceManagerHelper()
