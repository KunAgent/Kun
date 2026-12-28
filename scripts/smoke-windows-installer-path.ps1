# Dot-sourced only in the disposable installer account. Inspect HKCU directly:
# the environment API expands REG_EXPAND_SZ and masks unintended changes.
function Read-SmokeUserPath {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
  if ($null -eq $key) { return $null }
  try {
    if ($key.GetValueNames() -notcontains 'Path') { return $null }
    $kind = $key.GetValueKind('Path')
    Assert-True ($kind.ToString() -in @('String', 'ExpandString')) 'Unexpected user PATH type.'
    $raw = $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    return @{ Kind = $kind; Value = $raw }
  } finally { $key.Dispose() }
}

function Set-SmokeUserPath($Snapshot) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment', $true)
  try {
    if ($null -eq $Snapshot) { $key.DeleteValue('Path', $false) }
    else { $key.SetValue('Path', $Snapshot.Value, [Microsoft.Win32.RegistryValueKind]$Snapshot.Kind) }
  } finally { $key.Dispose() }
}

function Assert-SmokeUserPath([string]$Kind, [switch]$Uninstalled) {
  $actual = Read-SmokeUserPath
  $expected = $script:fixturePath
  if (-not $Uninstalled) { $expected += ';' + (Join-Path $script:installLocation 'bin') }
  Assert-True ($null -ne $actual -and $actual.Kind.ToString() -eq $Kind) 'User PATH registry type changed.'
  Assert-True ([string]::Equals($actual.Value, $expected, [StringComparison]::Ordinal)) 'User PATH entries changed.'
}
