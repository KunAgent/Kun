'use strict'

// Windows x64, Node 24 with npm, Git, Go, VS C++ tools, .NET SDK and full 7-Zip.
// No npm install in the caller's checkout. Only verified output survives.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, relative } = require('node:path')
const { checkMain, checkInstaller, sha256 } = require('./check-kundive-windows-acceptance.cjs')

function buildEnvironment(source) {
  // Do not forward publisher secrets, build overrides, dotenv loaders or CI tokens.
  const env = {}
  const allowed = ['Path', 'PATHEXT', 'SystemRoot', 'windir', 'ComSpec', 'TEMP', 'TMP',
    'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'APPDATA', 'LOCALAPPDATA',
    'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'SystemDrive',
    'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'PSModulePath', 'DOTNET_ROOT', 'GOROOT']
  for (const key of allowed) {
    const original = Object.keys(source).find(name => name.toLowerCase() === key.toLowerCase())
    if (original) env[key] = source[original]
  }
  return { ...env, KUN_APP_FLAVOR: 'development', KUN_WINDOWS_BUILD_ARCH: 'x64',
    KUN_GITHUB_APP_RELEASE_ENABLED: '0', KUN_GMAIL_RELEASE_ENABLED: '0',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false', DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    npm_config_audit: 'false', npm_config_fund: 'false' }
}

function snapshot(project, root, git = execFileSync) {
  // Include current worktree sources (including new scripts), not a stale HEAD,
  // ignored build products, release.local.env, user config or .git credentials.
  // The Windows runner can supply an 8.3 TEMP alias. Resolve the checkout
  // with the same native API used below, not any of its child directories.
  const checkout = realpathSync.native(project)
  const files = git('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: checkout, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\0')
  for (const file of files) {
    if (!/^(?:(?:build|examples|kun|native|packages|resources|scripts|src|vendor)\/|[^/]+\.(?:json|js|ts|cjs|md)$|LICENSE$)/.test(file)) continue
    assert.ok(!file.split(/[\\/]/).includes('..'), 'Invalid source path')
    if (/(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|.*\.env|.*\.(?:pfx|pem|p12|key)|(?:gmail-native|github-app)-client\.json|node_modules|\.cache|dist|out)(?:\/|$)/i.test(file)) continue
    if (/^resources\/(?:whisper\/(?:linux|darwin)-|bundled-extensions\/|officecli\/current\/|native\/)/.test(file)) continue
    const source = join(checkout, file)
    if (!existsSync(source)) continue // tracked deletion
    assert.ok(lstatSync(source).isFile() && !relative(source, realpathSync.native(source)), `Unexpected source link: ${file}`)
    const target = join(root, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(source, target, constants.COPYFILE_EXCL)
  }
}

async function build({ project = realpathSync(join(__dirname, '..')), platform = process.platform,
  arch = process.arch, source = process.env, run = execFileSync, stage = snapshot, verify = checkInstaller } = {}) {
  assert.ok(platform === 'win32' && arch === 'x64', 'KunDive acceptance requires Windows x64')
  const root = mkdtempSync(join(tmpdir(), 'kd-'))
  try {
    const clean = { ...buildEnvironment(source), npm_config_userconfig: join(root, 'empty.npmrc') }
    const env = { ...clean, KUN_BUILD_KUNDIVE_WINDOWS: 'accepted', KUN_FORCE_BUILD: '1' }
    const npm = join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
    const node = (args, variables = env) => run(process.execPath, args, { cwd: root, env: variables, stdio: 'inherit' })
    run('7z', ['i'], { cwd: root, env: clean, stdio: 'ignore' })
    stage(project, root)
    const { version } = JSON.parse(readFileSync(join(root, 'package.json')))
    assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/)
    writeFileSync(clean.npm_config_userconfig, '', { flag: 'wx' })
    node([npm, 'ci', '--no-audit', '--no-fund'], clean)
    node([npm, 'run', 'ensure:electron'], clean)
    node([npm, 'run', 'check:windows-installer-syntax'], clean)
    const helper = join(root, '.cache/kundive-native/x64/kundive-helper.exe')
    const dist = join(root, 'acceptance-dist')
    assert.ok(!existsSync(join(root, 'out')) && !existsSync(dist), 'Refusing stale build outputs')
    node([npm, 'run', 'build'])
    const main = checkMain(root)
    assert.ok(!existsSync(helper) && !existsSync(dist), 'Expected fresh beforePack and installer outputs')
    node(['node_modules/electron-builder/cli.js', '--config', 'scripts/kundive-windows-acceptance.config.cjs',
      '--publish', 'never', '--win', 'nsis', '--x64'])
    node(['scripts/check-package-size.cjs', '--platform', 'win32', '--arch', 'x64', '--dist-dir', dist], clean)
    const name = `Kun-KunDive-Acceptance-${version}-win-x64.exe`
    const installer = join(dist, name)
    assert.ok(lstatSync(installer).isFile() && lstatSync(helper).isFile(), 'Missing regular installer or helper')
    const hashes = await verify({ root, installer, main, version, env: clean, run })
    const output = join(project, '.cache/kundive-windows-acceptance')
    for (const dir of [dirname(output), output]) {
      mkdirSync(dir, { recursive: true })
      assert.ok(lstatSync(dir).isDirectory(), `Refusing redirected output: ${dir}`)
    }
    const result = mkdtempSync(join(output, 'verified-'))
    try {
      const target = join(result, name)
      copyFileSync(installer, target, constants.COPYFILE_EXCL)
      assert.equal(await sha256(target), hashes.installerSha256, 'Installer changed during copy')
      writeFileSync(join(result, 'checks.json'), JSON.stringify({ installer: name, version, ...hashes }, null, 2) + '\n', { flag: 'wx' })
      return target
    } catch (error) {
      rmSync(result, { recursive: true, force: true })
      throw error
    }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }) }
}

module.exports = { build, buildEnvironment, snapshot }
if (require.main === module) {
  if (process.argv.length !== 2) throw new Error('Usage: node scripts/build-kundive-windows-acceptance.cjs')
  build().then(path => console.log(`[KunDive] Verified unsigned acceptance installer: ${path}`))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
}
