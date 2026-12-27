function Get-InstallSources(
  [bool]$ValidateSecondary = $true,
  [bool]$IncludeMissingSecondary = $false
) {
  $primary = Normalize-FullPath (Get-EnvironmentValue 'KUN_INSTALLER_SOURCE')
  $secondary = Normalize-FullPath (Get-EnvironmentValue 'KUN_INSTALLER_SECONDARY_SOURCE')
  if (-not [string]::IsNullOrWhiteSpace($secondary)) {
    if (-not (Test-Path -LiteralPath $secondary)) {
      Write-InstallerDiagnostic "Ignoring missing current-user installation source: $secondary"
      if (-not $IncludeMissingSecondary) {
        $secondary = ''
      }
    } elseif (-not (Test-Path -LiteralPath $secondary -PathType Container)) {
      throw "The current-user installation source exists but is not a directory: $secondary"
    } elseif ($ValidateSecondary) {
      # Only the safe-root invariant is enforced while gathering sources.
      # Invoke-Prepare classifies an unverifiable current-user source as a
      # stale registration instead of aborting the whole installation.
      Assert-SafeInstallRoot $secondary 'External current-user installation source'
    }
  }
  $sources = @($primary, $secondary)
  $normalizedSources = @()
  foreach ($sourceValue in $sources) {
    $source = Normalize-FullPath $sourceValue
    if ([string]::IsNullOrWhiteSpace($source)) {
      continue
    }
    if (-not ($normalizedSources | Where-Object { Test-PathEqual $_ $source })) {
      $normalizedSources += $source
    }
  }
  return $normalizedSources
}

function Get-JournalRecords($Journal) {
  if ($null -ne $Journal.PSObject.Properties['Records']) {
    return @($Journal.Records)
  }
  if ($null -ne $Journal.PSObject.Properties['Stash']) {
    return @($Journal)
  }
  throw 'The preservation journal contains no recovery records.'
}

function Get-ManualPreservationRoot([string]$Source) {
  return Join-Path $Source ('.kun-installer-preserved-' + (Get-PathHash $Source))
}

function Assert-NoManualCleanupStaging([string]$Root) {
  if ([string]::IsNullOrWhiteSpace($Root) -or -not (Test-Path -LiteralPath $Root -PathType Container)) { return }
  Assert-SafeInstallRoot $Root 'Manual cleanup source'
  foreach ($entry in @(Get-ChildItem -LiteralPath $Root -Force)) {
    if ($entry.Name -match '^\.kun-cleanup-[0-9a-f]{12}$') {
      throw "Retained manual cleanup staging requires inspection before continuing: $($entry.FullName)"
    }
  }
}

function Get-ValidatedJournalRecord($Record, [bool]$AllowManualStash = $false) {
  $source = Normalize-FullPath ([string]$Record.Source)
  $target = Normalize-FullPath ([string]$Record.Target)
  $stash = Normalize-FullPath ([string]$Record.Stash)
  $destination = Normalize-FullPath ([string]$Record.RestoreDestination)
  if ([string]::IsNullOrWhiteSpace($source) -or [string]::IsNullOrWhiteSpace($target) -or
      [string]::IsNullOrWhiteSpace($stash) -or [string]::IsNullOrWhiteSpace($destination)) {
    throw 'The preservation journal contains an empty path.'
  }

  Assert-SafeInstallRoot $source 'Journal source'
  Assert-SafeInstallRoot $target 'Journal target'
  if (-not (Test-PathEqual $target (Get-JournalTarget))) {
    throw "The preservation journal record target does not match the current transaction: $target"
  }
  $manualStash = $AllowManualStash -and (Test-PathEqual $stash (Get-ManualPreservationRoot $source))
  if (-not $manualStash -and -not (Test-PathEqual $stash (Get-PreservationRoot $source))) {
    throw "The preservation journal references an unexpected recovery directory: $stash"
  }
  if ($manualStash -and (-not (Test-PathEqual $destination $source) -or -not (Test-PathEqual $target $source))) {
    throw "The manual preservation journal must restore files to their original directory: $source"
  }
  if (-not (Test-PathEqual $destination $source) -and -not (Test-PathEqual $destination $target)) {
    throw "The preservation journal references an unexpected restore destination: $destination"
  }
  if (Test-ReparsePoint $stash) {
    throw "The preservation directory is a reparse point: $stash"
  }
  $content = Join-Path $stash 'content'
  if (Test-ReparsePoint $content) {
    throw "The preservation content directory is a reparse point: $content"
  }

  if ($manualStash) {
    . (Join-Path $PSScriptRoot 'windows-installer-migration-payload-copy.ps1')
    [KunInstallerPayloadCopy]::ValidateTreeIfPresent($stash)
    foreach ($path in @($stash, $content)) {
      if ((Test-Path -LiteralPath $path) -and -not (Test-Path -LiteralPath $path -PathType Container)) {
        throw "The manual preservation directory is not a directory: $path"
      }
    }
    if ((Test-Path -LiteralPath $stash -PathType Container) -and
        (Get-ChildItem -LiteralPath $stash -Force | Where-Object { $_.Name -ne 'content' })) {
      throw "The manual preservation directory contains unexpected files: $stash"
    }
    if ((Test-Path -LiteralPath $content -PathType Container) -and
        (Get-ChildItem -LiteralPath $content -Force | Where-Object { $Record.Entries -notcontains $_.Name })) {
      throw "The manual preservation directory contains unrecorded files: $content"
    }
  }

  return @{
    Source = $source
    Target = $target
    RestoreDestination = $destination
    Stash = $stash
    Content = $content
    ManualStash = $manualStash
  }
}

function Invoke-RestoreJournal {
  $journal = Read-Journal
  if ($null -eq $journal) {
    return
  }

  $validatedRecords = @()
  $collisionNames = @()
  foreach ($recordValue in (Get-JournalRecords $journal)) {
    $record = Get-ValidatedJournalRecord $recordValue (-not (Test-AutomaticUpdateRequested))
    $validatedRecords += $record
    if (-not (Test-Path -LiteralPath $record.Content -PathType Container)) {
      continue
    }
    Assert-SafeInstallRoot $record.RestoreDestination 'Restore destination'
    foreach ($entry in @(Get-ChildItem -LiteralPath $record.Content -Force)) {
      if (Test-Path -LiteralPath (Join-Path $record.RestoreDestination $entry.Name)) {
        $collisionNames += $entry.Name
      }
    }
  }

  if ($collisionNames.Count -gt 0) {
    $remainingRecords = @()
    foreach ($record in $validatedRecords) {
      if (-not (Test-Path -LiteralPath $record.Content -PathType Container)) {
        continue
      }
      $remainingRecords += @{
        Source = $record.Source
        Target = $record.Target
        RestoreDestination = $record.RestoreDestination
        Stash = $record.Stash
        Entries = @($record.Content | Get-ChildItem -Force | ForEach-Object { $_.Name })
      }
    }
    Write-Journal @{
      SchemaVersion = 3
      Phase = 'restore-conflict'
      Records = $remainingRecords
    }
    throw ('Preserved install content conflicts with existing paths: ' + ($collisionNames -join ', '))
  }

  $movedEntries = 0
  foreach ($record in $validatedRecords) {
    if (-not (Test-Path -LiteralPath $record.Content -PathType Container)) {
      if (Test-Path -LiteralPath $record.Stash) {
        if ($record.ManualStash) {
          [KunInstallerPayloadCopy]::RemoveEmptyDirectory($record.Stash, 5000)
          if (Test-Path -LiteralPath $record.Stash) {
            throw "The manual preservation directory still contains files: $($record.Stash)"
          }
        } else {
          Remove-Item -LiteralPath $record.Stash -Recurse -Force
        }
      }
      continue
    }

    if (-not $record.ManualStash) {
      [IO.Directory]::CreateDirectory($record.RestoreDestination) | Out-Null
    }
    foreach ($entry in @(Get-ChildItem -LiteralPath $record.Content -Force)) {
      $destination = Join-Path $record.RestoreDestination $entry.Name
      if ($record.ManualStash) {
        [KunInstallerPayloadCopy]::MoveEntry($entry.FullName, $destination, 10000)
      } else {
        Move-Item -LiteralPath $entry.FullName -Destination $destination
      }
      $movedEntries += 1
      if ($movedEntries -eq 1) {
        Invoke-InstallerFaultPoint 'restore.after_first_entry'
      }
    }
    if ($record.ManualStash) {
      [KunInstallerPayloadCopy]::RemoveEmptyDirectory($record.Content, 5000)
      [KunInstallerPayloadCopy]::RemoveEmptyDirectory($record.Stash, 5000)
      if (Test-Path -LiteralPath $record.Stash) {
        throw "The manual preservation directory still contains files: $($record.Stash)"
      }
    } else {
      Remove-Item -LiteralPath $record.Stash -Recurse -Force
    }
  }

  Remove-Journal
}

function Write-PrepareDiagnostic([string]$Phase) {
  Write-InstallerDiagnostic "PREPARE phase=$Phase"
}

function Invoke-Prepare {
  $isAutomatic = Test-AutomaticUpdateRequested
  if (-not $isAutomatic) {
    foreach ($path in @(Get-JournalTransactionPaths)) {
      Assert-NoManualCleanupStaging $path
    }
  }
  Write-PrepareDiagnostic 'restore-journal'
  Clear-StaleEmptyJournalForPrepare
  Invoke-RestoreJournal

  Write-PrepareDiagnostic 'resolve-paths'
  $primarySource = Normalize-FullPath (Get-EnvironmentValue 'KUN_INSTALLER_SOURCE')
  $secondarySource = Normalize-FullPath (Get-EnvironmentValue 'KUN_INSTALLER_SECONDARY_SOURCE')
  $registeredSources = @(Get-InstallSources $true $true)
  $sources = @()
  [int]$staleSourceMask = 0
  $target = Normalize-FullPath (Get-EnvironmentValue 'KUN_INSTALLER_TARGET')
  if ([string]::IsNullOrWhiteSpace($target)) {
    throw 'KUN_INSTALLER_TARGET is required.'
  }

  Write-PrepareDiagnostic 'validate-sources'
  Assert-SafeInstallRoot $target 'Target'
  if ((Test-Path -LiteralPath $target) -and -not (Test-Path -LiteralPath $target -PathType Container)) {
    throw "The target exists but is not a directory: $target"
  }
  Assert-TargetVolumeReadyAndWritable $target (-not $isAutomatic)
  foreach ($source in $registeredSources) {
    Assert-SafeInstallRoot $source 'Source'
    if (-not (Test-Path -LiteralPath $source)) {
      if (Test-PathEqual $source $primarySource) {
        $staleSourceMask = $staleSourceMask -bor 1
      }
      if (Test-PathEqual $source $secondarySource) {
        $staleSourceMask = $staleSourceMask -bor 2
      }
      continue
    }
    if (-not (Test-Path -LiteralPath $source -PathType Container)) {
      throw "The registered source exists but is not a directory: $source"
    }

    $entries = @(Get-ChildItem -LiteralPath $source -Force)
    if ($entries.Count -eq 0) {
      if (Test-PathEqual $source $primarySource) {
        $staleSourceMask = $staleSourceMask -bor 1
      }
      if (Test-PathEqual $source $secondarySource) {
        $staleSourceMask = $staleSourceMask -bor 2
      }
      continue
    }

    if ((Test-PathEqual $source $secondarySource) -and
        (-not (Test-PathEqual $source $primarySource)) -and
        (-not (Test-RecoverableApplicationSource $source) -or
         -not (Test-PackagedApplicationPayload $source))) {
      # A leftover current-user installation that can no longer be verified as
      # a packaged Kun payload must not block the update. Retire its stale
      # registration and shortcuts, but leave its files untouched. When the
      # primary and secondary registrations share one directory, keep the
      # stricter primary-source checks instead of skipping the only source.
      Write-InstallerDiagnostic "Retiring the unverifiable current-user installation registration without modifying its files: $source"
      $staleSourceMask = $staleSourceMask -bor 2
      continue
    }

    Assert-RecoverableApplicationSource $source
    $sources += $source
  }

  if (-not $isAutomatic) {
    foreach ($source in $sources) {
      if (-not (Test-PathEqual $source $target) -and
          ((Test-PathWithin $source $target) -or (Test-PathWithin $target $source))) {
        throw "The old installation and new target overlap: $source -> $target"
      }
    }
  }
  $targetIsSource = $sources | Where-Object { Test-PathEqual $_ $target }
  if (-not $targetIsSource -and (Test-Path -LiteralPath $target -PathType Container)) {
    $targetEntries = @(Get-ChildItem -LiteralPath $target -Force)
    if ($targetEntries.Count -gt 0) {
      throw "The canonical target already contains files and cannot be merged safely: $target"
    }
  }

  Write-PrepareDiagnostic 'inspect-payloads'
  $preparedSources = @()
  foreach ($source in $sources) {
    $entries = @(Get-ChildItem -LiteralPath $source -Force)
    if (-not ($entries | Where-Object { Test-KnownApplicationEntry $_ })) {
      throw "The registered source has no recognized application payload: $source"
    }
    $knownDirectories = @($entries | Where-Object {
      $_.PSIsContainer -and (Test-KnownApplicationEntry $_)
    })
    foreach ($directory in $knownDirectories) {
      Assert-NoReparsePointsInTree $directory 'Recognized application directory'
    }
    if (-not $isAutomatic) {
      foreach ($entry in ($entries | Where-Object { -not $_.PSIsContainer -and (Test-KnownApplicationEntry $_) })) {
        if (Test-ReparsePoint $entry.FullName) {
          throw "Recognized application file is a reparse point: $($entry.FullName)"
        }
      }
    }
    $unknown = @($entries | Where-Object {
      -not (Test-KnownApplicationEntry $_) -and -not (Test-InstallerSelfEntry $_ $source)
    })
    $stash = Get-PreservationRoot $source
    if (-not $isAutomatic) {
      $manualStash = Get-ManualPreservationRoot $source
      if ((Test-Path -LiteralPath $manualStash) -and -not (Test-JournalPreservationRootBlocksRecovery $manualStash)) {
        # No files were moved if Prepare stopped before journaling the stash.
        Remove-EmptyManualPreservationRoot $manualStash
        $unknown = @($unknown | Where-Object { -not (Test-PathEqual $_.FullName $manualStash) })
      }
      foreach ($path in @($stash, $manualStash)) {
        if (Test-Path -LiteralPath $path) {
          throw "A preservation directory already exists without a recoverable journal: $path"
        }
      }
      # Only the in-place payload is extracted over the old directory. User
      # files at retired paths can stay put; cleanup never touches them.
      if (Test-PathEqual $source $target) {
        if ($unknown.Count -gt 0) {
          foreach ($entry in $unknown) {
            Assert-NoReparsePointsInTree $entry 'Preserved installation content'
          }
          $stash = $manualStash
        }
      } else {
        $unknown = @()
      }
    } elseif ($unknown.Count -gt 0 -and (Test-Path -LiteralPath $stash)) {
      throw "A preservation directory already exists without a recoverable journal: $stash"
    }
    $preparedSources += @{
      Source = $source
      Stash = $stash
      Unknown = $unknown
    }
  }

  Write-PrepareDiagnostic 'stop-processes'
  $stopResult = Stop-AppProcesses @($sources + $target)
  if ($stopResult.Outcome -ne 'stopped') {
    Write-BlockingProcessDiagnostic $stopResult
    throw 'Unable to stop verified application processes before migration.'
  }
  if ($isAutomatic) {
    Write-PrepareDiagnostic 'initialize-transaction'
    Initialize-UpdateTransaction
  }

  Write-PrepareDiagnostic 'preserve-user-files'
  $journal = @{
    SchemaVersion = 3
    Phase = 'preserving'
    Records = @()
  }
  try {
    foreach ($set in $preparedSources) {
      $record = @{
        Source = $set.Source
        Target = $target
        RestoreDestination = if (Test-PathEqual $set.Source $target) { $target } else { $set.Source }
        Stash = $set.Stash
        Entries = @($set.Unknown | ForEach-Object { $_.Name })
      }
      $content = Join-Path $set.Stash 'content'
      if (-not $isAutomatic -and $set.Unknown.Count -gt 0) {
        # Claim the empty stash before authorizing it in the journal; write the
        # journal before moving any files. A crash here leaves only empty dirs.
        . (Join-Path $PSScriptRoot 'windows-installer-migration-payload-copy.ps1')
        [KunInstallerPayloadCopy]::CreateNewDirectory($set.Stash)
        [KunInstallerPayloadCopy]::CreateNewDirectory($content)
      }
      $journal.Records += $record
      Write-Journal $journal
      if ($set.Unknown.Count -eq 0) {
        continue
      }
      if ($isAutomatic) {
        [IO.Directory]::CreateDirectory($content) | Out-Null
      }
      $stashItem = Get-Item -LiteralPath $set.Stash -Force
      $stashItem.Attributes = $stashItem.Attributes -bor [IO.FileAttributes]::Hidden
      foreach ($entry in $set.Unknown) {
        $destination = Join-Path $content $entry.Name
        if ($isAutomatic) {
          Move-Item -LiteralPath $entry.FullName -Destination $destination
        } else {
          [KunInstallerPayloadCopy]::MoveEntry($entry.FullName, $destination, 10000)
        }
      }
    }

    $journal.Phase = 'preserved'
    if ($journal.Records.Count -gt 0) {
      Write-Journal $journal
    }
    Write-InstallerResult ([string]$staleSourceMask)
  } catch {
    if (-not $isAutomatic) {
      try {
        Invoke-RestoreJournal
      } catch {
        Write-InstallerDiagnostic "PREPARE_JOURNAL_RETAINED error=$($_.Exception.Message)"
      }
    }
    throw
  }
}

function Assert-FallbackCleanupSource([string]$Source) {
  $journal = Read-Journal
  if ($null -ne $journal) {
    $matchesJournal = Get-JournalRecords $journal | Where-Object {
      Test-PathEqual ([string]$_.Source) $Source
    }
    if ($matchesJournal) {
      return
    }
    throw "The cleanup source does not match the preservation journal: $Source"
  }

  $target = Normalize-FullPath (Get-EnvironmentValue 'KUN_INSTALLER_TARGET')
  if (-not (Test-PathEqual $Source $target)) {
    throw "The cleanup source has no preservation journal and does not match the install target: $Source"
  }
  Assert-ApplicationSourceIdentity $Source
}

function Write-CleanupOccupancyDiagnostic([string]$BlockedPath, [string]$SourceRoot) {
  $holders = @()
  try {
    $rmHolders = @([KunInstallerPayloadCopy]::FindLockingProcesses($BlockedPath) | Where-Object {
      -not [string]::IsNullOrWhiteSpace([string]$_)
    })
    $holders += $rmHolders
  } catch {
    Write-InstallerDiagnostic "CLEANUP_LOCK_PROBE path=$BlockedPath error=$($_.Exception.Message)"
  }
  try {
    $currentPid = 0
    [void][int]::TryParse((Get-EnvironmentValue 'KUN_INSTALLER_SELF_PID'), [ref]$currentPid)
    foreach ($proc in @(Get-VerifiedAppProcesses @($SourceRoot) $currentPid)) {
      $holders += ("app-pid=$([int]$proc.ProcessId) name=$([string]$proc.Name)")
    }
  } catch {
    Write-InstallerDiagnostic "CLEANUP_APP_PROCESS_PROBE path=$SourceRoot error=$($_.Exception.Message)"
  }
  $uniqueHolders = @($holders | Select-Object -Unique)
  $summary = if ($uniqueHolders.Count -eq 0) { 'none-identified' } else { ($uniqueHolders -join ', ') }
  Write-InstallerDiagnostic "CLEANUP_BLOCKED path=$BlockedPath holders=$summary"
  if ($uniqueHolders.Count -eq 0) {
    return ''
  }
  return ($uniqueHolders -join ', ')
}

function Invoke-FallbackCleanup {
  $source = Normalize-FullPath (Get-EnvironmentValue 'KUN_INSTALLER_SOURCE')
  if ([string]::IsNullOrWhiteSpace($source) -or -not (Test-Path -LiteralPath $source -PathType Container)) {
    return
  }
  Assert-SafeInstallRoot $source 'Source'
  Assert-FallbackCleanupSource $source
  Assert-NoManualCleanupStaging $source

  $knownEntries = @(Get-ChildItem -LiteralPath $source -Force | Where-Object {
    (Test-KnownApplicationEntry $_) -and -not (Test-InstallerSelfEntry $_ $source)
  })
  foreach ($entry in $knownEntries) {
    if ($entry.PSIsContainer) {
      Assert-NoReparsePointsInTree $entry 'Recognized application directory'
    } elseif (Test-ReparsePoint $entry.FullName) {
      throw "Recognized application file is a reparse point: $($entry.FullName)"
    }
  }

  $target = Normalize-FullPath (Get-EnvironmentValue 'KUN_INSTALLER_TARGET')
  $isInPlace = (-not [string]::IsNullOrWhiteSpace($target)) -and (Test-PathEqual $source $target)
  . (Join-Path $PSScriptRoot 'windows-installer-migration-payload-copy.ps1')

  # An in-place install need not be able to create anything next to itself.
  # A retired root can still be removed transactionally when sibling staging
  # is available; if its parent denies creation, stage inside and retain it.
  $stageInsideSource = $isInPlace
  $trashRoot = ''
  $moved = @()
  $blockedPath = $source
  try {
    if ($knownEntries.Count -gt 0) {
      $leaf = '.kun-cleanup-' + [Guid]::NewGuid().ToString('N').Substring(0, 12)
      if (-not $stageInsideSource) {
        $blockedPath = Join-Path (Split-Path -Parent $source) $leaf
        try {
          Assert-SafeInstallRoot $blockedPath 'Manual cleanup staging'
          [KunInstallerPayloadCopy]::CreateNewDirectory($blockedPath)
          $trashRoot = $blockedPath
        } catch {
          $reason = $_.Exception.GetBaseException()
          if ($reason -isnot [ComponentModel.Win32Exception] -or $reason.NativeErrorCode -ne 5) { throw }
          $stageInsideSource = $true
        }
      }
      if ($stageInsideSource) {
        $blockedPath = Join-Path $source $leaf
        Assert-SafeInstallRoot $blockedPath 'Manual cleanup staging'
        [KunInstallerPayloadCopy]::CreateNewDirectory($blockedPath)
        $trashRoot = $blockedPath
      }
      Write-InstallerDiagnostic "CLEANUP_STAGING path=$trashRoot insideSource=$stageInsideSource"
      try {
        $trashItem = Get-Item -LiteralPath $trashRoot -Force
        $trashItem.Attributes = $trashItem.Attributes -bor [IO.FileAttributes]::Hidden
      } catch {
        # Hidden attribute is cosmetic; ignore failures on long or restricted paths.
      }
      foreach ($entry in $knownEntries) {
        $entrySource = Normalize-FullPath $entry.FullName
        $entryStaged = Join-Path $trashRoot $entry.Name
        $blockedPath = $entrySource
        [KunInstallerPayloadCopy]::MoveEntry($entrySource, $entryStaged, 10000)
        $moved += @{ Source = $entrySource; Staged = $entryStaged }
        if ($moved.Count -eq 1) { Invoke-InstallerFaultPoint 'cleanup.after_first_move' }
      }
    }

    if (-not $stageInsideSource -and @(Get-ChildItem -LiteralPath $source -Force).Count -eq 0) {
      $blockedPath = $source
      [KunInstallerPayloadCopy]::RemoveEmptyDirectory($source, 10000)
    }
  } catch {
    $failureMessage = $_.Exception.Message
    $holderSummary = Write-CleanupOccupancyDiagnostic $blockedPath $source
    $holderDetail = if ([string]::IsNullOrWhiteSpace($holderSummary)) { '' } else { " Locking processes: $holderSummary." }
    $rollbackFailures = @()
    for ($index = $moved.Count - 1; $index -ge 0; $index -= 1) {
      $item = $moved[$index]
      try {
        [KunInstallerPayloadCopy]::MoveEntry([string]$item.Staged, [string]$item.Source, 10000)
      } catch {
        $rollbackFailures += ("$($item.Source): $($_.Exception.Message)")
      }
    }
    if ($rollbackFailures.Count -eq 0) {
      if (-not [string]::IsNullOrWhiteSpace($trashRoot)) {
        try {
          [KunInstallerPayloadCopy]::RemoveEmptyDirectory($trashRoot, 5000)
        } catch {
          Write-InstallerDiagnostic "CLEANUP_STAGING_DIR_RETAINED path=$trashRoot error=$($_.Exception.Message)"
        }
      }
      Write-InstallerDiagnostic "CLEANUP_ROLLBACK outcome=restored count=$($moved.Count)"
      try {
        Invoke-RestoreJournal
      } catch {
        Write-InstallerDiagnostic "CLEANUP_JOURNAL_RETAINED error=$($_.Exception.Message)"
      }
      throw "Could not remove previous application files because $blockedPath is in use or inaccessible ($failureMessage).$holderDetail The existing installation was kept unchanged."
    }
    Write-InstallerDiagnostic (
      "CLEANUP_ROLLBACK outcome=incomplete restored=$($moved.Count - $rollbackFailures.Count) " +
      "failed=$($rollbackFailures.Count) staging=$trashRoot"
    )
    throw "Could not clean $blockedPath ($failureMessage).$holderDetail Rollback could not restore all staged entries from ${trashRoot}: $($rollbackFailures -join '; ')"
  }

  if (-not [string]::IsNullOrWhiteSpace($trashRoot)) {
    try {
      foreach ($item in $moved) {
        [KunInstallerPayloadCopy]::Remove([string]$item.Staged)
      }
      [KunInstallerPayloadCopy]::RemoveEmptyDirectory($trashRoot, 5000)
      if (Test-Path -LiteralPath $trashRoot) {
        throw 'The staging directory is not empty.'
      }
    } catch {
      # The payload has left its original paths. A locked stage must not
      # prevent replacement; keep the directory and its diagnostic location.
      Write-InstallerDiagnostic "CLEANUP_STAGING_DEFERRED path=$trashRoot error=$($_.Exception.Message)"
      if (-not [string]::IsNullOrWhiteSpace($ResultPath)) {
        try {
          Write-InstallerResult 'staging-retained'
        } catch {
          Write-InstallerDiagnostic "CLEANUP_RESULT_FAILED error=$($_.Exception.Message)"
        }
      }
    }
  }
}

function Remove-EmptyLegacyContainers {
  $candidates = @()
  $primary = Normalize-FullPath (Get-EnvironmentValue 'KUN_INSTALLER_SOURCE')
  $secondary = Normalize-FullPath (Get-EnvironmentValue 'KUN_INSTALLER_SECONDARY_SOURCE')
  $primaryIsStale = [string]::Equals(
    (Get-EnvironmentValue 'KUN_INSTALLER_PRIMARY_SOURCE_STALE'),
    '1',
    [StringComparison]::Ordinal
  )
  $secondaryIsStale = [string]::Equals(
    (Get-EnvironmentValue 'KUN_INSTALLER_SECONDARY_SOURCE_STALE'),
    '1',
    [StringComparison]::Ordinal
  )
  # Prepare performs the positive secondary-source validation before cleanup.
  # Restore can run after the packaged payload has already been removed.
  foreach ($source in @(Get-InstallSources $false)) {
    if (($primaryIsStale -and (Test-PathEqual $source $primary)) -or
        ($secondaryIsStale -and (Test-PathEqual $source $secondary))) {
      continue
    }
    $candidates += $source
    $parent = Split-Path -Parent $source
    if (Test-LegacyLeaf (Split-Path -Leaf $parent)) {
      $candidates += $parent
    }
  }

  $isAutomatic = Test-AutomaticUpdateRequested
  $target = Normalize-FullPath (Get-EnvironmentValue 'KUN_INSTALLER_TARGET')
  foreach ($candidate in @($candidates | Select-Object -Unique)) {
    if (-not $isAutomatic -and (Test-PathWithin $target $candidate)) { continue }
    if ((Test-Path -LiteralPath $candidate -PathType Container) -and
        @(Get-ChildItem -LiteralPath $candidate -Force).Count -eq 0) {
      Assert-SafeInstallRoot $candidate 'Empty legacy container'
      if ($isAutomatic) {
        Remove-Item -LiteralPath $candidate -Force
      } else {
        . (Join-Path $PSScriptRoot 'windows-installer-migration-payload-copy.ps1')
        try {
          [KunInstallerPayloadCopy]::RemoveEmptyDirectory($candidate, 5000)
        } catch {
          $reason = $_.Exception.GetBaseException()
          if ($reason -isnot [ComponentModel.Win32Exception] -or $reason.NativeErrorCode -notin @(5, 32, 33)) { throw }
          Write-InstallerDiagnostic "CLEANUP_EMPTY_LEGACY_DIR_RETAINED path=$candidate error=$($_.Exception.Message)"
        }
      }
    }
  }
}

function Stage-ExtractedUpdatePayload {
  $transaction = Read-UpdateTransaction
  if ($null -eq $transaction -or [string]$transaction.Phase -ne 'prepared') {
    throw 'Only a prepared automatic update may stage an extracted candidate.'
  }
  if (-not (Test-AutomaticUpdateRequested)) { throw 'Candidate staging requires an automatic update.' }
  # This is the helper's own fixed NSIS plugin child, never a caller-provided
  # source path. The authoritative transaction stage and same-volume cutover
  # remain unchanged; only extraction uses the shorter temporary directory.
  $candidate = Normalize-FullPath (Join-Path $PSScriptRoot 'kun-candidate')
  $stage = Normalize-FullPath ([string]$transaction.StageRoot)
  foreach ($path in @($candidate, $stage)) { Assert-SafeInstallRoot $path 'Automatic update candidate staging' }
  foreach ($path in @(
    ([string]$transaction.Source), ([string]$transaction.Target), $stage,
    ([string]$transaction.BackupRoot), ([string]$transaction.OldPayloadRoot),
    ([string]$transaction.FailedPayloadRoot), ([string]$transaction.AssetsRoot),
    (Get-JournalPath), (Get-UpdateTransactionPath)
  )) {
    if ((Test-PathWithin $candidate $path) -or (Test-PathWithin $path $candidate)) {
      throw 'The extracted candidate overlaps an authoritative install or recovery path.'
    }
  }
  . (Join-Path $PSScriptRoot 'windows-installer-migration-payload-copy.ps1')
  [KunInstallerPayloadCopy]::Validate($candidate)
  $manifest = Join-Path $candidate 'resources\kun-runtime-integrity.json'
  Assert-NonEmptyPayloadFile $manifest 'the extracted candidate runtime integrity manifest'
  Assert-PackagedInstallPayloadAt $candidate
  [KunInstallerPayloadCopy]::CopyExtractedCandidate($candidate, $stage)
  Assert-PackagedInstallPayloadAt $stage
  Write-InstallerDiagnostic 'STAGED_CANDIDATE verified=tree-type-size phase=prepared'
  # NSIS owns the temporary child lifetime. On failure retain the journal,
  # backup and partial stage so the authenticated rollback path can recover.
}

function Assert-UpdateHealthResult {
  $transaction = Read-UpdateTransaction
  if ($null -eq $transaction) { throw 'The automatic update transaction is unavailable.' }
  $path = Normalize-FullPath ([string]$transaction.HealthResult)
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw 'The candidate application did not report update health.' }
  # Electron writes UTF-8 without a BOM. Windows PowerShell otherwise uses the ANSI code page.
  $result = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
  $messageProperty = $result.PSObject.Properties['message']
  $healthMessage = if ($null -eq $messageProperty) { '' } else { ([string]$messageProperty.Value -replace '[\r\n]+', ' ').Trim() }
  Write-InstallerDiagnostic "HEALTH_RESULT ok=$([bool]$result.ok) version=$([string]$result.version) message=$healthMessage"
  $versionMismatch = -not [string]::IsNullOrWhiteSpace([string]$transaction.NewVersion) -and
    -not [string]::Equals([string]$result.version, [string]$transaction.NewVersion, [StringComparison]::OrdinalIgnoreCase)
  if (-not [bool]$result.ok -or
      $versionMismatch -or
      -not [string]::Equals([string]$result.token, [string]$transaction.HealthToken, [StringComparison]::Ordinal) -or
      -not (Test-PathEqual ([string]$result.installDir) ([string]$transaction.Target))) {
    $detail = if ([string]::IsNullOrWhiteSpace($healthMessage)) { '' } else { " $healthMessage" }
    throw "The candidate application failed the update health handshake.$detail"
  }
}
