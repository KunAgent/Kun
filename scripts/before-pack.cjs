const { prepareGitHubAppResource } = require('./prepare-github-app-resource.cjs')
const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const { join } = require('node:path')
const { prepareGmailNativeResource } = require('./prepare-gmail-native-resource.cjs')
const { validateInstalledKunDependencies } = require('./packaged-kun-dependencies.cjs')
const { assertMacSigningConfiguration } = require('./mac-signing-policy.cjs')
const { buildKundiveHelper } = require('./build-kundive-helper.cjs')

const WHISPER_RESOURCES_DIR = join(__dirname, '..', 'resources', 'whisper')

function normalizePlatform(platform) {
  if (platform === 'mac') return 'darwin'
  if (platform === 'win') return 'win32'
  return platform
}

function normalizeArch(arch) {
  if (arch === 'x64' || arch === 1) return 'x64'
  if (arch === 'arm64' || arch === 3) return 'arm64'
  throw new Error(`[before-pack] Unsupported Whisper runner arch: ${arch}`)
}

async function beforePack(context) {
  assertMacSigningConfiguration(context)
  validateInstalledKunDependencies(context.packager?.projectDir ?? join(__dirname, '..'))
  const platform = normalizePlatform(context.electronPlatformName)
  const arch = normalizeArch(context.arch)
  if (platform === 'darwin' || platform === 'win32') buildKundiveHelper({
    root: context.packager?.projectDir, arch, platform,
    accepted: (platform === 'win32' ? process.env.KUN_BUILD_KUNDIVE_WINDOWS : process.env.KUN_BUILD_KUNDIVE_M3) === 'accepted'
  })
  await prepareGitHubAppResource({ projectDir: context.packager?.projectDir ?? join(__dirname, '..'),
    enabled: process.env.KUN_GITHUB_APP_RELEASE_ENABLED, sourcePath: process.env.KUN_GITHUB_APP_CLIENT_CONFIG_FILE })
  await prepareGmailNativeResource({ projectDir: context.packager?.projectDir ?? join(__dirname, '..'), platform,
    enabled: process.env.KUN_GMAIL_RELEASE_ENABLED, sourcePath: process.env.KUN_GMAIL_CLIENT_CONFIG_FILE })
  if (process.env.KUN_SKIP_WHISPER_RUNNER === '1') {
    console.warn(`[before-pack] Skipping bundled Whisper runner for ${platform}-${arch}.`)
  } else {
    execFileSync(
      process.execPath,
      [
        join(__dirname, 'prepare-whisper-runner.cjs'),
        '--platform',
        platform,
        '--arch',
        arch
      ],
      {
        cwd: join(__dirname, '..'),
        stdio: 'inherit'
      }
    )
  }

  execFileSync(
    process.execPath,
    [
      join(__dirname, 'prepare-officecli.cjs'),
      '--platform',
      platform,
      '--arch',
      arch
    ],
    {
      cwd: join(__dirname, '..'),
      stdio: 'inherit'
    }
  )
}

exports._internals = {
  normalizePlatform,
  normalizeArch
}
exports.default = beforePack
