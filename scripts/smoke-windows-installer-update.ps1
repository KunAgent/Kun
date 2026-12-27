# Dot-sourced only by the clean-CI installer smoke. These tests exercise the
# compiled installer, not a real cross-version upgrade or normal desktop launch.
# Runtime health data is temporary; Electron may write disposable CI-profile caches.
#
# GitHub Actions Windows runners execute workflow steps in pwsh (PowerShell 7),
# which prepends its .NET Core Modules directory to PSModulePath. When npm
# spawns Windows PowerShell 5.1 (`powershell.exe`), auto-loading system modules
# (e.g. CimCmdlets or Microsoft.PowerShell.Security) fails if PowerShell 7's
# incompatible assemblies appear ahead of $PSHOME\Modules.
function Initialize-SmokeDesktopModulePath {
  if (-not $PSVersionTable.ContainsKey('PSEdition') -or $PSVersionTable['PSEdition'] -ne 'Desktop') {
    return
  }
  if ([string]::IsNullOrWhiteSpace($env:PSModulePath)) {
    return
  }
  $desktopModules = [IO.Path]::Combine($PSHOME, 'Modules')
  $orderedModules = [Collections.Generic.List[string]]::new()
  $orderedModules.Add($desktopModules)
  foreach ($entry in ($env:PSModulePath -split ';')) {
    if ([string]::IsNullOrWhiteSpace($entry)) { continue }
    if ($entry -match '(?i)(?:^|\\)PowerShell\\(?:7|[89]|[1-9]\d+)(?:\\|$)') { continue }
    if ([string]::Equals($entry.TrimEnd('\'), $desktopModules.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) { continue }
    $orderedModules.Add($entry)
  }
  $env:PSModulePath = $orderedModules.ToArray() -join ';'
}

Initialize-SmokeDesktopModulePath

function Invoke-SmokeUninstaller {
  $installedUninstaller = Join-Path $script:installLocation 'Uninstall Kun.exe'
  if (-not (Test-Path -LiteralPath $installedUninstaller -PathType Leaf)) { return }
  $uninstallerCopy = Join-Path $script:root 'Uninstall Kun smoke.exe'
  Copy-Item -LiteralPath $installedUninstaller -Destination $uninstallerCopy -Force
  try {
    # _?= makes this process represent the full NSIS uninstall lifecycle.
    Invoke-CheckedProcess 'uninstall' $uninstallerCopy @(
      '/S',
      '/currentuser',
      ('_?={0}' -f $script:installLocation)
    )
  } finally {
    Remove-Item -LiteralPath $uninstallerCopy -Force -ErrorAction SilentlyContinue
  }
}

function Resolve-SmokeExpectedVersion([string]$Value) {
  if ([string]::IsNullOrWhiteSpace($Value)) { $Value = $env:KUN_APP_VERSION }
  if ([string]::IsNullOrWhiteSpace($Value)) { $Value = $env:DEEPSEEK_GUI_APP_VERSION }
  if ([string]::IsNullOrWhiteSpace($Value)) {
    $Value = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../package.json') -Raw | ConvertFrom-Json).version
  }
  if ([string]::IsNullOrWhiteSpace($Value)) { throw 'The expected release version is required.' }
  return $Value.Trim()
}

function Get-SmokeDirectoryAcl([string]$Path) {
  $sections = [Security.AccessControl.AccessControlSections]::Access
  $method = [IO.Directory].GetMethod('GetAccessControl', [Type[]]@([string], [Security.AccessControl.AccessControlSections]))
  if ($null -ne $method) {
    return [IO.Directory]::GetAccessControl($Path, $sections)
  }
  return [IO.FileSystemAclExtensions]::GetAccessControl([IO.DirectoryInfo]::new($Path), $sections)
}

function Set-SmokeDirectoryAcl([string]$Path, [Security.AccessControl.DirectorySecurity]$Acl) {
  $method = [IO.Directory].GetMethod(
    'SetAccessControl',
    [Type[]]@([string], [Security.AccessControl.DirectorySecurity])
  )
  if ($null -ne $method) {
    [IO.Directory]::SetAccessControl($Path, $Acl)
    return
  }
  [IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($Path), $Acl)
}

function Invoke-SmokeManualOverwriteWithRestrictedParent {
  $source = $script:installLocation
  Assert-True ($source.StartsWith($script:root + '\', [StringComparison]::OrdinalIgnoreCase)) `
    'The manual overwrite smoke must own its temporary installation.'
  Find-KunRegistration
  $parent = Split-Path -Parent $source
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  # This-directory-only deny: the child remains writable without granting elevation.
  $denyRule = [Security.AccessControl.FileSystemAccessRule]::new(
    $sid, [Security.AccessControl.FileSystemRights]::CreateDirectories,
    [Security.AccessControl.AccessControlType]::Deny
  )
  $restrictedAcl = Get-SmokeDirectoryAcl $parent
  $restrictedAcl.AddAccessRule($denyRule)
  $probe = Join-Path $parent ('denied-probe-' + [Guid]::NewGuid().ToString('N'))
  $sentinel = Join-Path $source 'smoke-manual-user-file.txt'
  $contents = 'manual overwrite user bytes ' + [Guid]::NewGuid().ToString('N')
  $beforeLog = (Get-Content -LiteralPath $script:diagnosticPath -Raw).Length
  try {
    Set-SmokeDirectoryAcl $parent $restrictedAcl
    $denied = $false
    try {
      [IO.Directory]::CreateDirectory($probe) | Out-Null
    } catch {
      $denied = $_.Exception.GetBaseException() -is [UnauthorizedAccessException]
    }
    Assert-True $denied 'The fixture must deny creation of new sibling directories.'
    [IO.File]::WriteAllText($sentinel, $contents)
    Invoke-CheckedProcess 'restricted-parent-manual-overwrite' $script:InstallerPath @('/S', '/currentuser')
    Find-KunRegistration
    Assert-True ([IO.File]::ReadAllText($sentinel) -ceq $contents) 'Manual overwrite changed user bytes.'
    Assert-True (Test-Path -LiteralPath (Join-Path $source 'Kun.exe') -PathType Leaf) 'Manual overwrite did not publish the payload.'
    $log = (Get-Content -LiteralPath $script:diagnosticPath -Raw).Substring($beforeLog)
    $stagePattern = 'CLEANUP_STAGING path=' + [regex]::Escape($source.TrimEnd('\') + '\.kun-cleanup-') + '[0-9a-f]{12} insideSource=True'
    foreach ($marker in @('SUCCESS action=Prepare', 'SUCCESS action=FallbackCleanup', 'SUCCESS action=Restore')) {
      Assert-True ($log.Contains($marker)) "Manual overwrite is missing native marker: $marker"
    }
    Assert-True ($log -match $stagePattern) 'Manual overwrite did not stage inside its existing target.'
    Assert-True (@(Get-ChildItem -LiteralPath $source -Force -Filter '.kun-*').Count -eq 0) 'Manual overwrite left staging or preservation data.'
  } finally {
    $restoredAcl = Get-SmokeDirectoryAcl $parent
    $restoredAcl.RemoveAccessRuleSpecific($denyRule)
    Set-SmokeDirectoryAcl $parent $restoredAcl
  }
}

function Invoke-SmokeAutomaticUpdate([string]$Scenario) {
  Assert-True ($script:installLocation.StartsWith($script:root + '\', [StringComparison]::OrdinalIgnoreCase)) `
    'The automatic update smoke must own its temporary installation.'
  Find-KunRegistration
  # Read the actual installed payload: CI can override the source package version.
  $archive = Join-Path $script:installLocation 'resources\app.asar'
  $version = & node (Join-Path $PSScriptRoot 'smoke-windows-installer-version.cjs') $archive
  Assert-True ($LASTEXITCODE -eq 0) "[$Scenario] Unable to read the installed app version."
  Assert-True (-not [string]::IsNullOrWhiteSpace($version)) "[$Scenario] Installed app version is empty."
  Write-Host "[$Scenario] Installed app version: $version"
  Assert-True ($version.Trim() -eq $script:ExpectedVersion) `
    "[$Scenario] Installed desktop version $version does not match release target $script:ExpectedVersion."
  $sentinel = Join-Path $script:installLocation 'smoke-preserved-user-file.txt'
  $sentinelValue = 'owned smoke user file ' + [Guid]::NewGuid().ToString('N')
  Set-Content -LiteralPath $sentinel -Value $sentinelValue -Encoding UTF8
  $beforeLog = if (Test-Path -LiteralPath $script:diagnosticPath) {
    (Get-Content -LiteralPath $script:diagnosticPath -Raw).Length
  } else { 0 }
  $recoveryRoot = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'KunInstallerRecovery'
  $guid = (Get-Item -LiteralPath $script:installRegistryPath).PSChildName
  $transactionPath = Join-Path $recoveryRoot ($guid + '-update.json')
  Assert-True (-not (Test-Path -LiteralPath $transactionPath)) 'The compiled update smoke must not adopt an existing transaction.'
  $previousBackups = @(Get-ChildItem -LiteralPath $recoveryRoot -Directory -Filter 'update-backup-*' -ErrorAction SilentlyContinue |
    ForEach-Object { $_.FullName })
  $environment = @{
    KUN_INSTALLER_UPDATE_SOURCE = $script:installLocation
    KUN_INSTALLER_OLD_VERSION = $version
    KUN_INSTALLER_NEW_VERSION = $version
    KUN_PENDING_UPDATE_RESULT = $null
    KUN_PENDING_UPDATE_PATH = $null
  }
  $previous = @{}
  try {
    foreach ($name in $environment.Keys) {
      $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
      [Environment]::SetEnvironmentVariable($name, $environment[$name], 'Process')
    }
    # No --force-run: only the installer's bounded health probe launches.
    # Without a GUI pending-result owner, the existing installer completion
    # path finalizes after its health probe; do not bypass that lifecycle here.
    Invoke-CheckedProcess $Scenario $script:InstallerPath @('/S', '/currentuser', '--updated')
  } finally {
    foreach ($name in $previous.Keys) {
      [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }
  }
  # Health publishes its result just before app.exit. Wait for fixture-owned
  # processes to finish naturally before the next scenario renames the payload.
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  do {
    $owned = @(Get-CimInstance Win32_Process | Where-Object {
      -not [string]::IsNullOrWhiteSpace([string]$_.ExecutablePath) -and
        ([string]$_.ExecutablePath).StartsWith($script:installLocation + '\', [StringComparison]::OrdinalIgnoreCase)
    })
    if ($owned.Count -eq 0) { break }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $deadline)
  Assert-True ($owned.Count -eq 0) "[$Scenario] Fixture health processes did not exit naturally."
  $log = (Get-Content -LiteralPath $script:diagnosticPath -Raw).Substring($beforeLog)
  $cursor = 0
  foreach ($marker in @(
    'NSIS update-boundary=prepared',
    'SUCCESS action=StageExtractedUpdatePayload',
    'START action=ResolveRecoveryExecutable',
    'NSIS update-boundary=registration-original',
    'NSIS update-boundary=cutover',
    'SUCCESS action=SwitchUpdatePayload',
    'SUCCESS action=ValidateCutover',
    'SUCCESS action=CommitUpdateTransaction',
    'SUCCESS action=FinalizeUpdateTransaction'
  )) {
    $found = $log.IndexOf($marker, $cursor, [StringComparison]::Ordinal)
    Assert-True ($found -ge 0) "[$Scenario] Missing or out-of-order native marker: $marker"
    $cursor = $found + $marker.Length
  }
  Find-KunRegistration
  Assert-True ((Get-Content -LiteralPath $sentinel -Raw).Trim() -eq $sentinelValue) "[$Scenario] User file was not preserved."
  Assert-True (-not (Test-Path -LiteralPath $transactionPath)) "[$Scenario] Transaction was not finalized."
  $newBackups = @(Get-ChildItem -LiteralPath $recoveryRoot -Directory -Filter 'update-backup-*' -ErrorAction SilentlyContinue |
    Where-Object { $previousBackups -notcontains $_.FullName })
  Assert-True ($newBackups.Count -eq 0) "[$Scenario] Recovery backups remain after finalization."
  foreach ($suffix in @('.kun-stage-*', '.kun-old-*', '.kun-failed')) {
    $leftovers = @(Get-ChildItem -Path ($script:installLocation + $suffix) -ErrorAction SilentlyContinue)
    Assert-True ($leftovers.Count -eq 0) "[$Scenario] Recovery sibling remains: $suffix"
  }
  Assert-True (Test-Path -LiteralPath (Join-Path $script:installLocation 'Uninstall Kun.exe') -PathType Leaf) `
    "[$Scenario] The staged uninstaller did not reach the final payload."
}

function Move-SmokeInstallationToActiveStageName {
  $original = $script:installLocation
  $active = $original + '.kun-stage-424242'
  Assert-True ($original.StartsWith($script:root + '\', [StringComparison]::OrdinalIgnoreCase)) 'The fixture must remain under its temporary root.'
  Assert-True (-not (Test-Path -LiteralPath $active)) 'The active-stage fixture path is already occupied.'
  Find-KunRegistration
  $location = Get-ItemPropertyValue -LiteralPath $script:installRegistryPath -Name InstallLocation
  Assert-True (Test-PathEqual $location $original) 'The fixture no longer owns its install registration.'
  $uninstallValues = @{}
  foreach ($name in @('UninstallString', 'QuietUninstallString', 'DisplayIcon')) {
    $value = [string](Get-ItemPropertyValue -LiteralPath $script:uninstallRegistryPath -Name $name)
    Assert-True ($value.IndexOf($original, [StringComparison]::OrdinalIgnoreCase) -ge 0) "The fixture does not own uninstall value $name."
    $uninstallValues[$name] = $value
  }
  $originalBin = Join-Path $original 'bin'
  $activeBin = Join-Path $active 'bin'
  $pathSnapshot = Read-SmokeUserPath
  $userPath = $pathSnapshot.Value
  $pathParts = @($userPath -split ';')
  $ownedPathParts = @($pathParts | Where-Object {
    [string]::Equals($_.Trim().TrimEnd('\'), $originalBin, [StringComparison]::OrdinalIgnoreCase)
  })
  Assert-True ($ownedPathParts.Count -gt 0) 'The fixture does not own its original user PATH entry.'
  Move-Item -LiteralPath $original -Destination $active
  $script:installLocation = $active
  Assert-True (Test-PathEqual (Get-ItemPropertyValue -LiteralPath $script:installRegistryPath -Name InstallLocation) $original) `
    'Install registration changed while preparing the fixture.'
  Set-ItemProperty -LiteralPath $script:installRegistryPath -Name InstallLocation -Value $active
  foreach ($name in $uninstallValues.Keys) {
    Assert-True ((Get-ItemPropertyValue -LiteralPath $script:uninstallRegistryPath -Name $name) -eq $uninstallValues[$name]) `
      "Uninstall registration changed while preparing the fixture: $name"
    $value = [string]$uninstallValues[$name]
    $offset = $value.IndexOf($original, [StringComparison]::OrdinalIgnoreCase)
    $updated = $value.Substring(0, $offset) + $active + $value.Substring($offset + $original.Length)
    Set-ItemProperty -LiteralPath $script:uninstallRegistryPath -Name $name -Value $updated
  }
  Assert-True ([string]::Equals((Read-SmokeUserPath).Value, $userPath, [StringComparison]::Ordinal)) `
    'User PATH changed while preparing the fixture.'
  $updatedPathParts = @($pathParts | ForEach-Object {
    if ([string]::Equals($_.Trim().TrimEnd('\'), $originalBin, [StringComparison]::OrdinalIgnoreCase)) {
      $activeBin
    } else {
      $_
    }
  })
  Set-SmokeUserPath @{ Kind = $pathSnapshot.Kind; Value = ($updatedPathParts -join ';') }
  $shell = New-Object -ComObject WScript.Shell
  foreach ($folder in @('DesktopDirectory', 'Programs')) {
    $shortcutRoot = [Environment]::GetFolderPath($folder)
    foreach ($file in @(Get-ChildItem -LiteralPath $shortcutRoot -Filter 'Kun.lnk' -Recurse -File -ErrorAction SilentlyContinue)) {
      $shortcut = $shell.CreateShortcut($file.FullName)
      if ([string]::IsNullOrWhiteSpace([string]$shortcut.TargetPath)) { continue }
      if (-not (Test-PathEqual $shortcut.TargetPath (Join-Path $original 'Kun.exe'))) { continue }
      $shortcut.TargetPath = Join-Path $active 'Kun.exe'
      $shortcut.WorkingDirectory = $active
      $shortcut.IconLocation = (Join-Path $active 'Kun.exe') + ',0'
      $shortcut.Save()
    }
  }
  Find-KunRegistration
}
