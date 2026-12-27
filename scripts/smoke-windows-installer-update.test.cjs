'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')

const builderRequire = createRequire(require.resolve('electron-builder/package.json'))
const appBuilderRequire = createRequire(builderRequire.resolve('app-builder-lib/package.json'))
const { createPackage } = appBuilderRequire('@electron/asar')
const versionReader = join(__dirname, 'smoke-windows-installer-version.cjs')

const support = readFileSync(join(__dirname, 'smoke-windows-installer-update.ps1'), 'utf8').replace(/\r\n/g, '\n')
const driver = readFileSync(join(__dirname, 'smoke-windows-installer.ps1'), 'utf8').replace(/\r\n/g, '\n')
const installer = readFileSync(join(__dirname, '../build/installer.nsh'), 'utf8').replace(/\r\n/g, '\n')
const manualUpgrade = readFileSync(join(__dirname, '../build/installer-manual-upgrade.nsh'), 'utf8').replace(/\r\n/g, '\n')

test('compiled update scenarios remain inside the clean-runner smoke before uninstall', () => {
  assert.match(driver, /\$env:CI -ne 'true'/)
  assert.match(driver, /\$existingKun\.Count -eq 0/)
  const original = driver.indexOf("Invoke-SmokeAutomaticUpdate 'same-version-automatic-update'")
  const active = driver.indexOf("Invoke-SmokeAutomaticUpdate 'active-stage-source-automatic-update'")
  assert.ok(original > driver.indexOf("'The installed Kun CLI smoke failed.'"))
  assert.ok(active > original)
  assert.ok(driver.indexOf('Move-SmokeInstallationToActiveStageName', original) < active)
  assert.ok(driver.indexOf('  Invoke-SmokeUninstaller', active) > active)
})

test('covers the compiled manual overwrite with an ACL-denied parent and restores the fixture ACL', () => {
  const manual = support.slice(
    support.indexOf('function Invoke-SmokeManualOverwriteWithRestrictedParent'),
    support.indexOf('function Invoke-SmokeAutomaticUpdate')
  )
  assert.ok(driver.indexOf('  Invoke-SmokeManualOverwriteWithRestrictedParent') > driver.indexOf('$existingKun.Count -eq 0'))
  assert.ok(driver.indexOf("smoke-windows-installer-update.ps1'") < driver.indexOf('$existingKun.Count -eq 0'))
  assert.match(support, /function Initialize-SmokeDesktopModulePath[\s\S]*\$PSVersionTable\['PSEdition'\] -ne 'Desktop'[\s\S]*\[IO\.Path\]::Combine\(\$PSHOME, 'Modules'\)[\s\S]*\$env:PSModulePath = \$orderedModules\.ToArray\(\) -join ';'[\s\S]*\nInitialize-SmokeDesktopModulePath\n/)
  assert.doesNotMatch(support, /\b(?:Get|Set)-Acl\b/)
  assert.match(support, /\[IO\.Directory\]::GetAccessControl\(\$Path, \$sections\)/)
  assert.match(support, /\[IO\.Directory\]::SetAccessControl\(\$Path, \$Acl\)/)
  assert.match(manual, /WindowsIdentity\]::GetCurrent\(\)\.User/)
  assert.match(manual, /FileSystemRights\]::CreateDirectories,\s*\[Security.AccessControl.AccessControlType\]::Deny/)
  assert.match(manual, /Assert-True \$denied/)
  assert.match(manual, /'restricted-parent-manual-overwrite' \$script:InstallerPath @\('\/S', '\/currentuser'\)/)
  assert.match(manual, /ReadAllText\(\$sentinel\) -ceq \$contents/)
  assert.match(manual, /SUCCESS action=Prepare.*SUCCESS action=FallbackCleanup.*SUCCESS action=Restore/)
  assert.match(manual, /CLEANUP_STAGING path=.*insideSource=True/)
  assert.match(manual, /finally \{\s*\$restoredAcl = Get-SmokeDirectoryAcl \$parent\s*\$restoredAcl\.RemoveAccessRuleSpecific\(\$denyRule\)\s*Set-SmokeDirectoryAcl \$parent \$restoredAcl/)
})

test('keeps the manual cleanup log and gates recursive uninstall before PATH changes', () => {
  assert.match(manualUpgrade, /kunRunMigrationHelper FallbackCleanup[\s\S]*FileExists[^\n]+KunInstallerResultPath[\s\S]*StrCpy \$KunInstallerDiagnosticExternal 1/)
  const uninstall = installer.slice(installer.indexOf('!macro customUnInstall\n'))
  assert.match(uninstall, /\$\{ifNot\} \$\{isUpdated\}[\s\S]*kunRunMigrationHelper CleanupJournal[^\n]*\n\s*\$\{if\} \$KunInstallerHelperExitCode != 0[\s\S]*SetErrorLevel 1\n\s*Quit[\s\S]*DetailPrint "Removing \$INSTDIR/)
})

test('reads both transaction versions from the installed app archive', () => {
  assert.match(support, /\$archive = Join-Path \$script:installLocation 'resources\\app\.asar'/)
  assert.match(support, /\$version = & node \(Join-Path \$PSScriptRoot 'smoke-windows-installer-version\.cjs'\) \$archive/)
  assert.match(support, /Assert-True \(\$LASTEXITCODE -eq 0\)/)
  assert.match(support, /KUN_INSTALLER_OLD_VERSION = \$version/)
  assert.match(support, /KUN_INSTALLER_NEW_VERSION = \$version/)
  assert.doesNotMatch(support, /\.\.\\package\.json/)
})

test('requires the installed desktop self-version to match the separately supplied release target', () => {
  assert.match(driver, /\[string\]\$ExpectedVersion/)
  assert.match(driver, /\$ExpectedVersion = Resolve-SmokeExpectedVersion \$ExpectedVersion/)
  assert.match(support, /\$Value = \$env:KUN_APP_VERSION/)
  assert.match(support, /Assert-True \(\$version\.Trim\(\) -eq \$script:ExpectedVersion\)/)
})

async function createInstalledArchive(t, packageContents) {
  const root = mkdtempSync(join(tmpdir(), 'kun installer version '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const payload = join(root, 'payload')
  const resources = join(root, 'installed app', 'resources')
  mkdirSync(payload, { recursive: true })
  mkdirSync(resources, { recursive: true })
  if (packageContents !== undefined) writeFileSync(join(payload, 'package.json'), packageContents)
  else writeFileSync(join(payload, 'placeholder'), '')
  const archive = join(resources, 'app.asar')
  await createPackage(payload, archive)
  return archive
}

function runVersionReader(archive) {
  return spawnSync(process.execPath, [versionReader, archive], {
    encoding: 'utf8',
    env: { ...process.env, KUN_APP_VERSION: '9.9.9', DEEPSEEK_GUI_APP_VERSION: '8.8.8' }
  })
}

test('reads source, daily and release versions from actual ASAR payloads, not environment overrides', async (t) => {
  for (const version of ['0.4.3', '0.0.0-dev-20261031-0414', '0.4.4']) {
    await t.test(version, async (t) => {
      const archive = await createInstalledArchive(t, JSON.stringify({ version }))
      const result = runVersionReader(archive)
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout.trim(), version)
    })
  }
})

test('fails closed when the installed archive or its package version is invalid', async (t) => {
  const missing = runVersionReader(join(tmpdir(), 'missing-kun-installer-app.asar'))
  assert.notEqual(missing.status, 0)
  assert.equal(missing.stdout, '')
  for (const contents of [undefined, '{', '{}', '{"version":""}', '{"version":123}', '{"version":"not-semver"}']) {
    const archive = await createInstalledArchive(t, contents)
    const result = runVersionReader(archive)
    assert.notEqual(result.status, 0, `Unexpected success for ${contents}`)
    assert.equal(result.stdout, '')
  }
})

test('uses the installer no-pending lifecycle without force-run and restores inherited environment', () => {
  assert.match(support, /KUN_PENDING_UPDATE_RESULT = \$null/)
  assert.match(support, /KUN_PENDING_UPDATE_PATH = \$null/)
  assert.match(support, /KUN_INSTALLER_UPDATE_SOURCE = \$script:installLocation/)
  assert.match(support, /@\('\/S', '\/currentuser', '--updated'\)/)
  assert.doesNotMatch(support, /@\([^\n]*--force-run/)
  assert.match(support, /finally \{[\s\S]*SetEnvironmentVariable\(\$name, \$previous\[\$name\], 'Process'\)/)
  assert.doesNotMatch(support, /-Action FinalizeUpdateTransaction/)
})

test('requires compiled extraction, cutover, commit and finalize evidence plus retained user bytes', () => {
  for (const marker of [
    'NSIS update-boundary=prepared', 'SUCCESS action=StageExtractedUpdatePayload',
    'START action=ResolveRecoveryExecutable',
    'NSIS update-boundary=registration-original',
    'NSIS update-boundary=cutover', 'SUCCESS action=SwitchUpdatePayload',
    'SUCCESS action=ValidateCutover', 'SUCCESS action=CommitUpdateTransaction',
    'SUCCESS action=FinalizeUpdateTransaction'
  ]) assert.ok(support.includes(marker), marker)
  assert.match(support, /\$log\.IndexOf\(\$marker, \$cursor/)
  assert.match(support, /Get-Content -LiteralPath \$sentinel -Raw/)
  assert.match(support, /\$newBackups\.Count -eq 0/)
  assert.match(support, /-not \(Test-Path -LiteralPath \$transactionPath\)/)
})

test('rebinds only the owned temporary installation and exact previously discovered registry keys', () => {
  assert.match(support, /\$original\.StartsWith\(\$script:root \+ '\\'/)
  assert.match(support, /Test-PathEqual \$location \$original/)
  assert.match(support, /Set-ItemProperty -LiteralPath \$script:installRegistryPath -Name InstallLocation -Value \$active/)
  assert.match(support, /Set-ItemProperty -LiteralPath \$script:uninstallRegistryPath/)
  assert.match(support, /@\('UninstallString', 'QuietUninstallString', 'DisplayIcon'\)/)
  assert.match(support, /Test-PathEqual \$shortcut.TargetPath \(Join-Path \$original 'Kun.exe'\)/)
  assert.doesNotMatch(support, /HKLM:|Stop-Process|taskkill/)
})

test('rebinds only the exact owned user PATH component and preserves unrelated components', () => {
  assert.match(support, /\$originalBin = Join-Path \$original 'bin'/)
  assert.match(support, /\$activeBin = Join-Path \$active 'bin'/)
  assert.match(support, /\[string\]::Equals\(\$_\.Trim\(\)\.TrimEnd\('\\'\), \$originalBin, \[StringComparison\]::OrdinalIgnoreCase\)/)
  assert.match(support, /Assert-True \(\$ownedPathParts\.Count -gt 0\)/)
  assert.match(support, /\(Read-SmokeUserPath\)\.Value, \$userPath, \[StringComparison\]::Ordinal\)/)
  assert.match(support, /\$activeBin\s*\} else \{\s*\$_\s*\}/)
  assert.match(support, /Set-SmokeUserPath @\{ Kind = \$pathSnapshot.Kind; Value = \(\$updatedPathParts -join ';'\)/)
  assert.match(driver, /Assert-SmokeUserPath ExpandString[\s\S]*Assert-SmokeUserPath String -Uninstalled[\s\S]*Set-SmokeUserPath \$originalPath/)
  assert.match(installer, /kunRunMigrationHelper RemovePath/)
  assert.doesNotMatch(installer + support, /(?:Get|Set)EnvironmentVariable\('Path'/)
  assert.ok(driver.includes('smoke-installed-kundive.cjs'))
})
