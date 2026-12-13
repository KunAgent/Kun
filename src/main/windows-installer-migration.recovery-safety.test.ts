import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const helperPath = join(process.cwd(), 'build/windows-installer-migration.ps1')
const helperModulePaths = [
  'windows-installer-migration-paths.ps1',
  'windows-installer-migration-journal.ps1',
  'windows-installer-migration-filesystem.ps1',
  'windows-installer-migration-payload-copy.ps1',
  'windows-installer-migration-actions.ps1',
  'windows-installer-migration-recovery-env.ps1'
].map((fileName) => join(process.cwd(), 'build', fileName))
const windowsOnly = process.platform === 'win32' ? describe : describe.skip
const tempRoots: string[] = []

function makeTempRoot(): string {
  // os.tmpdir() is often an 8.3 path (RUNNER~1 / ADMINI~1). The installer
  // stores GetFullPath, which expands that to the long path.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kun-installer-migration-')))
  tempRoots.push(root)
  return root
}

function canonicalInstallerPath(path: string): string {
  const stripped = path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
  try {
    return realpathSync.native(stripped).replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
  } catch {
    return stripped
  }
}

function runHelper(input: {
  action: 'ResolvePath' | 'ResolveSource' | 'ResolveUpdateScope' | 'Recover' | 'Prepare' | 'FallbackCleanup' | 'Restore' | 'ValidatePayload' | 'CleanupInPlaceLeftovers' | 'CleanupJournal'
  source?: string
  secondary?: string
  currentUserSource?: string
  currentUserUninstallCommand?: string
  allUsersSource?: string
  allUsersUninstallCommand?: string
  updateSource?: string
  candidate?: string
  candidateExplicit?: boolean
  target?: string
  journal?: string
  resultPath?: string
  uninstallCommand?: string
  scriptPath?: string
  userProfile?: string
  primarySourceStale?: boolean
  secondarySourceStale?: boolean
  inPlaceUpdate?: boolean
  installMode?: 'CurrentUser' | 'all'
  appGuid?: string
  canonicalLeaf?: string
  appExecutable?: string
  productName?: string
  diagnosticPath?: string
  faultPoint?: string
}) {
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const resultPath = input.resultPath ??
    (input.scriptPath ? undefined : join(makeTempRoot(), 'resolver-result.txt'))
  return spawnSync(
    powershell,
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      input.scriptPath ?? helperPath,
      '-Action',
      input.action,
      ...(resultPath ? ['-ResultPath', resultPath] : [])
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...(input.userProfile ? { USERPROFILE: input.userProfile } : {}),
        KUN_INSTALLER_SOURCE: input.source ?? '',
        KUN_INSTALLER_SECONDARY_SOURCE: input.secondary ?? '',
        KUN_INSTALLER_CURRENT_USER_SOURCE: input.currentUserSource ?? '',
        KUN_INSTALLER_CURRENT_USER_UNINSTALL_STRING: input.currentUserUninstallCommand ?? '',
        KUN_INSTALLER_ALL_USERS_SOURCE: input.allUsersSource ?? '',
        KUN_INSTALLER_ALL_USERS_UNINSTALL_STRING: input.allUsersUninstallCommand ?? '',
        KUN_INSTALLER_UPDATE_SOURCE: input.updateSource ?? '',
        KUN_INSTALLER_CANDIDATE: input.candidate ?? '',
        KUN_INSTALLER_CANDIDATE_EXPLICIT: input.candidateExplicit ? '1' : '0',
        KUN_INSTALLER_TARGET: input.target ?? '',
        KUN_INSTALLER_JOURNAL: input.journal ?? join(makeTempRoot(), 'journal.json'),
        KUN_INSTALLER_UNINSTALL_STRING: input.uninstallCommand ?? '',
        KUN_INSTALLER_PRIMARY_SOURCE_STALE: input.primarySourceStale ? '1' : '0',
        KUN_INSTALLER_SECONDARY_SOURCE_STALE: input.secondarySourceStale ? '1' : '0',
        KUN_INSTALLER_IN_PLACE_UPDATE: input.inPlaceUpdate ? '1' : '0',
        KUN_INSTALLER_AUTOMATIC_UPDATE: '0',
        KUN_INSTALLER_FAULT_INJECTION: input.faultPoint ? '1' : '0',
        KUN_INSTALLER_FAULT_POINT: input.faultPoint ?? '',
        KUN_INSTALLER_INSTALL_MODE: input.installMode ?? 'CurrentUser',
        KUN_INSTALLER_APP_GUID: input.appGuid ?? 'test-kun-app-guid',
        KUN_INSTALLER_CANONICAL_LEAF: input.canonicalLeaf ?? 'Kun',
        KUN_INSTALLER_APP_EXECUTABLE: input.appExecutable ?? 'Kun.exe',
        KUN_INSTALLER_PRODUCT_NAME: input.productName ?? 'Kun',
        KUN_INSTALLER_SELF_PID: String(process.pid),
        KUN_INSTALLER_SELF_PATH: '',
        ...(input.diagnosticPath ? { KUN_INSTALLER_DIAGNOSTIC_PATH: input.diagnosticPath } : {})
      }
    }
  )
}

function processError(result: ReturnType<typeof runHelper>): string {
  return String(result.stderr ?? '')
}

function readJournal(path: string): { Records: Array<{ Stash: string }> } {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as {
    Records: Array<{ Stash: string }>
  }
}

function releaseChild(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve) => {
    try { child.stdin?.write('\n') } catch { /* ignore */ }
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    const timer = setTimeout(() => child.kill(), 5_000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

function removeTempRoot(root: string) {
  const deadline = Date.now() + 5_000
  let lastError: unknown
  while (Date.now() <= deadline) {
    try {
      rmSync(root, { recursive: true, force: true })
      return
    } catch (error) {
      lastError = error
      if ((error as NodeJS.ErrnoException).code !== 'EBUSY' && (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
  throw lastError
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()
    if (root) removeTempRoot(root)
  }
})

describe('manual fallback cleanup and journal recovery contracts', () => {
  it('stages manual cleanup reversibly, preserves in-place root, and logs lock holders', () => {
    const actions = readFileSync(join(process.cwd(), 'build/windows-installer-migration-actions.ps1'), 'utf8')
    const cleanup = actions.slice(
      actions.indexOf('function Invoke-FallbackCleanup'),
      actions.indexOf('function Remove-EmptyLegacyContainers')
    )
    expect(cleanup).toContain('$stageInsideSource = $isInPlace')
    expect(cleanup).toContain('$blockedPath = Join-Path $source $leaf')
    expect(cleanup).toContain('[KunInstallerPayloadCopy]::CreateNewDirectory($blockedPath)')
    expect(cleanup).toContain('[KunInstallerPayloadCopy]::MoveEntry($entrySource, $entryStaged, 10000)')
    expect(cleanup).toContain('if (-not $stageInsideSource -and @(Get-ChildItem -LiteralPath $source -Force).Count -eq 0)')
    expect(cleanup).toContain('[KunInstallerPayloadCopy]::RemoveEmptyDirectory($source, 10000)')
    expect(cleanup).toContain('Write-CleanupOccupancyDiagnostic $blockedPath $source')
    expect(cleanup).toContain('CLEANUP_ROLLBACK outcome=restored')
    expect(cleanup).toContain('Invoke-RestoreJournal')
    expect(cleanup).toContain('CLEANUP_JOURNAL_RETAINED')
    expect(cleanup).toContain('CLEANUP_ROLLBACK outcome=incomplete')
    expect(cleanup.indexOf('Invoke-RestoreJournal')).toBeLessThan(
      cleanup.indexOf('CLEANUP_ROLLBACK outcome=incomplete')
    )
    expect(cleanup.indexOf('RemoveEmptyDirectory($source, 10000)')).toBeLessThan(
      cleanup.indexOf('[KunInstallerPayloadCopy]::Remove([string]$item.Staged)')
    )
  })

  it('only retires cross-target preservation journals proven empty and non-conflicting', () => {
    const actions = readFileSync(join(process.cwd(), 'build/windows-installer-migration-actions.ps1'), 'utf8')
    const prepare = actions.slice(
      actions.indexOf('function Invoke-Prepare'),
      actions.indexOf('function Assert-FallbackCleanupSource')
    )
    expect(prepare.indexOf('Clear-StaleEmptyJournalForPrepare')).toBeGreaterThan(-1)
    expect(prepare.indexOf('Clear-StaleEmptyJournalForPrepare')).toBeLessThan(
      prepare.indexOf('Invoke-RestoreJournal')
    )

    const journalScript = readFileSync(join(process.cwd(), 'build/windows-installer-migration-journal.ps1'), 'utf8')
    const retire = journalScript.slice(
      journalScript.indexOf('function Clear-StaleEmptyJournalForPrepare'),
      journalScript.indexOf('function Invoke-CleanupJournal')
    )
    expect(retire).toContain('Assert-JournalStorageTrusted')
    expect(retire).toContain('$schemaVersion -ne 3')
    expect(retire).toContain('Get-JournalAppGuid')
    expect(retire).toContain('Get-NormalizedInstallMode')
    expect(retire).toContain("'restore-conflict'")
    expect(retire).toContain('Get-ExistingJournalPreservationRoots')
    expect(retire).toContain('Test-JournalPreservationRootBlocksRecovery $stash')
  })
})

windowsOnly('Windows installer migration helper', () => {
  it('leaves user files in place at a retired source throughout manual migration', () => {
    const root = makeTempRoot()
    const source = join(root, 'DeepSeek GUI')
    const target = join(root, 'Kun')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(join(source, 'resources'), { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(source, 'notes.txt'), 'keep me')

    const prepared = runHelper({ action: 'Prepare', source, target, journal })
    expect(prepared.status, processError(prepared)).toBe(0)
    expect(readFileSync(join(source, 'notes.txt'), 'utf8')).toBe('keep me')
    expect(existsSync(join(source, 'Kun.exe'))).toBe(true)
    expect(existsSync(readJournal(journal).Records[0].Stash)).toBe(false)

    // Manual overwrite owns the allowlisted cleanup; no old uninstaller runs first.
    const cleaned = runHelper({ action: 'FallbackCleanup', source, target, journal })
    expect(cleaned.status, processError(cleaned)).toBe(0)
    expect(existsSync(join(source, 'Kun.exe'))).toBe(false)
    expect(readFileSync(join(source, 'notes.txt'), 'utf8')).toBe('keep me')

    const restored = runHelper({ action: 'Restore', source, target, journal })
    expect(restored.status, processError(restored)).toBe(0)
    expect(readFileSync(join(source, 'notes.txt'), 'utf8')).toBe('keep me')
    expect(existsSync(journal)).toBe(false)
  }, 15_000)

  it('rolls back the first staged move and restores user content from inside the target', () => {
    const root = makeTempRoot()
    const source = join(root, 'Kun')
    const journal = join(root, 'recovery', 'journal.json')
    const diagnosticPath = join(root, 'recovery', 'diagnostic.log')
    const input = { source, target: source, journal, diagnosticPath }
    mkdirSync(source)
    writeFileSync(join(source, 'Kun.exe'), 'old app')
    writeFileSync(join(source, 'ffmpeg.dll'), 'old DLL')
    writeFileSync(join(source, 'notes.txt'), 'private bytes')

    const prepared = runHelper({ action: 'Prepare', ...input })
    expect(prepared.status, processError(prepared)).toBe(0)
    const stash = readJournal(journal).Records[0].Stash
    expect(stash.toLowerCase()).toMatch(/\\kun\\\.kun-installer-preserved-[0-9a-f]{16}$/u)
    expect(readFileSync(join(stash, 'content', 'notes.txt'), 'utf8')).toBe('private bytes')
    const uninstall = runHelper({ action: 'CleanupJournal', ...input })
    expect(uninstall.status).toBe(1)
    expect(uninstall.stderr).toContain('must be recovered before uninstalling')

    const cleaned = runHelper({ action: 'FallbackCleanup', ...input, faultPoint: 'cleanup.after_first_move' })
    expect(cleaned.status).toBe(1)
    expect(cleaned.stderr).toContain('KUN_INSTALLER_FAULT_INJECTION:cleanup.after_first_move')
    expect(readFileSync(diagnosticPath, 'utf8')).toContain('CLEANUP_ROLLBACK outcome=restored count=1')
    expect(readdirSync(source).sort()).toEqual(['Kun.exe', 'ffmpeg.dll', 'notes.txt'].sort())
    expect(readFileSync(join(source, 'Kun.exe'), 'utf8')).toBe('old app')
    expect(readFileSync(join(source, 'ffmpeg.dll'), 'utf8')).toBe('old DLL')
    expect(readFileSync(join(source, 'notes.txt'), 'utf8')).toBe('private bytes')
    expect(existsSync(journal)).toBe(false)
  }, 30_000)

  it('retires the payload in place when a separate old parent denies sibling staging', () => {
    const root = makeTempRoot()
    const restricted = join(root, 'restricted parent')
    const source = join(restricted, 'DeepSeek GUI')
    const target = join(root, 'Kun')
    const journal = join(root, 'recovery', 'journal.json')
    const diagnosticPath = join(root, 'recovery', 'diagnostic.log')
    const input = { source, target, journal, diagnosticPath }
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'old app')
    writeFileSync(join(source, 'notes.txt'), 'keep in the old location')
    const icacls = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe')
    const denied = spawnSync(icacls, [restricted, '/deny', '*S-1-1-0:(AD)'], { encoding: 'utf8' })
    expect(denied.status, processError(denied)).toBe(0)
    try {
      expect(() => mkdirSync(join(restricted, 'forbidden sibling'))).toThrow()

      const impossibleTarget = runHelper({
        action: 'Prepare', ...input, target: join(restricted, 'Kun')
      })
      expect(impossibleTarget.status).toBe(1)
      expect(impossibleTarget.stderr).toContain('The target directory cannot be created under')
      expect(readFileSync(join(source, 'Kun.exe'), 'utf8')).toBe('old app')
      expect(existsSync(journal)).toBe(false)

      const prepared = runHelper({ action: 'Prepare', ...input })
      expect(prepared.status, processError(prepared)).toBe(0)
      const cleaned = runHelper({ action: 'FallbackCleanup', ...input })
      expect(cleaned.status, processError(cleaned)).toBe(0)
      const restored = runHelper({ action: 'Restore', ...input })
      expect(restored.status, processError(restored)).toBe(0)
      const diagnostic = readFileSync(diagnosticPath, 'utf8')
      const staged = diagnostic.match(/CLEANUP_STAGING path=(.+?) insideSource=True/u)
      expect(staged, diagnostic).toBeTruthy()
      const stagedPath = staged?.[1] ?? ''
      expect(stagedPath).toMatch(/\\\.kun-cleanup-[0-9a-f]{12}$/iu)
      expect(canonicalInstallerPath(stagedPath.slice(0, stagedPath.lastIndexOf('\\')))).toBe(canonicalInstallerPath(source))
      expect(readdirSync(source)).toEqual(['notes.txt'])
      expect(readFileSync(join(source, 'notes.txt'), 'utf8')).toBe('keep in the old location')
      expect(existsSync(journal)).toBe(false)
    } finally {
      const reset = spawnSync(icacls, [restricted, '/remove:d', '*S-1-1-0'], { encoding: 'utf8' })
      expect(reset.status, processError(reset)).toBe(0)
    }
  }, 30_000)

  it('leaves retained cleanup staging and a junction at the reserved name untouched', () => {
    const root = makeTempRoot()
    const source = join(root, 'Kun')
    const outside = join(root, 'outside')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(source)
    mkdirSync(outside)
    writeFileSync(join(source, 'Kun.exe'), 'old app')
    writeFileSync(join(outside, 'keep.txt'), 'keep')
    const staging = join(source, '.kun-cleanup-123456abcdef')
    symlinkSync(outside, staging, 'junction')

    for (const action of ['Prepare', 'FallbackCleanup', 'CleanupJournal'] as const) {
      const result = runHelper({ action, source, target: source, journal })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('Retained manual cleanup staging requires inspection')
    }
    expect(existsSync(staging)).toBe(true)
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep')
    expect(readFileSync(join(source, 'Kun.exe'), 'utf8')).toBe('old app')
    expect(existsSync(journal)).toBe(false)
  }, 30_000)

  it('authorizes fallback cleanup for a validated source without unknown content', () => {
    const root = makeTempRoot()
    const source = join(root, 'DeepSeek GUI')
    const target = join(root, 'Kun')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(join(source, 'resources'), { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')

    const prepared = runHelper({ action: 'Prepare', source, target, journal })
    expect(prepared.status, processError(prepared)).toBe(0)
    expect(existsSync(journal)).toBe(true)

    // The validated preparation record authorizes direct allowlisted cleanup.
    const cleaned = runHelper({ action: 'FallbackCleanup', source, target, journal })
    expect(cleaned.status, processError(cleaned)).toBe(0)
    expect(existsSync(source)).toBe(false)

    const restored = runHelper({ action: 'Restore', source, target, journal })
    expect(restored.status, processError(restored)).toBe(0)
    expect(existsSync(journal)).toBe(false)
  })

  it('recovers an interrupted preservation journal idempotently without stashing the Electron runtime', () => {
    const root = makeTempRoot()
    const source = join(root, 'Custom Install')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(source, 'electron_wer.dll'), 'old runtime')
    writeFileSync(join(source, 'personal.txt'), 'personal')

    const prepared = runHelper({ action: 'Prepare', source, target: source, journal })
    expect(prepared.status, processError(prepared)).toBe(0)
    expect(existsSync(join(source, 'personal.txt'))).toBe(false)
    expect(readFileSync(join(source, 'electron_wer.dll'), 'utf8')).toBe('old runtime')

    const firstRecovery = runHelper({ action: 'Recover', source, target: source, journal })
    expect(firstRecovery.status, processError(firstRecovery)).toBe(0)
    expect(readFileSync(join(source, 'personal.txt'), 'utf8')).toBe('personal')

    const secondRecovery = runHelper({ action: 'Recover', source, target: source, journal })
    expect(secondRecovery.status, processError(secondRecovery)).toBe(0)
    expect(readdirSync(source).sort()).toEqual(['Kun.exe', 'electron_wer.dll', 'personal.txt'])
  })

  it('rejects a recovery journal whose application identity was changed', () => {
    const root = makeTempRoot()
    const source = join(root, 'Custom Install')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(source, 'personal.txt'), 'personal')

    const prepared = runHelper({ action: 'Prepare', source, target: source, journal })
    expect(prepared.status, processError(prepared)).toBe(0)
    const journalData = JSON.parse(readFileSync(journal, 'utf8').replace(/^\uFEFF/, '')) as {
      AppGuid: string
      Records: Array<{ Stash: string }>
    }
    journalData.AppGuid = 'other-app-guid'
    writeFileSync(journal, JSON.stringify(journalData, null, 2), 'utf8')

    const recovery = runHelper({ action: 'Recover', source, target: source, journal })

    expect(recovery.status).not.toBe(0)
    expect(processError(recovery)).toContain('application identity does not match')
    expect(existsSync(join(source, 'personal.txt'))).toBe(false)
    expect(readFileSync(join(journalData.Records[0].Stash, 'content', 'personal.txt'), 'utf8'))
      .toBe('personal')
  })

  it('quarantines an existing journal under a cross-user-writable directory', () => {
    const root = makeTempRoot()
    const source = join(root, 'Kun')
    const recoveryDirectory = join(root, 'recovery')
    const journal = join(recoveryDirectory, 'journal.json')
    mkdirSync(source, { recursive: true })
    mkdirSync(recoveryDirectory, { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(source, 'personal.txt'), 'do not move')
    writeFileSync(journal, JSON.stringify({
      SchemaVersion: 3,
      AppGuid: 'test-kun-app-guid',
      InstallMode: 'current',
      Target: source,
      Records: []
    }), 'utf8')
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const icacls = spawnSync(
      join(systemRoot, 'System32', 'icacls.exe'),
      [recoveryDirectory, '/inheritance:r', '/grant:r', '*S-1-1-0:(OI)(CI)F'],
      { encoding: 'utf8' }
    )
    expect(icacls.status, String(icacls.stderr ?? '')).toBe(0)

    const recovery = runHelper({ action: 'Recover', source, target: source, journal })

    expect(recovery.status, processError(recovery)).toBe(0)
    expect(existsSync(journal)).toBe(false)
    expect(readdirSync(recoveryDirectory).filter((name) =>
      /^journal\.json\.untrusted-[a-f0-9]{32}$/u.test(name)
    )).toHaveLength(1)
    expect(readFileSync(join(source, 'personal.txt'), 'utf8')).toBe('do not move')
  })

  it('preserves registered per-user content alongside an all-users source', () => {
    const root = makeTempRoot()
    const source = join(root, 'Machine Kun')
    const secondary = join(root, 'User Kun')
    const journal = join(root, 'recovery', 'journal.json')
    for (const directory of [source, secondary]) {
      mkdirSync(join(directory, 'resources'), { recursive: true })
      writeFileSync(join(directory, 'Kun.exe'), 'app')
      writeFileSync(join(directory, 'resources', 'app.asar'), 'packaged app')
      writeFileSync(join(directory, 'personal.txt'), directory)
    }

    const result = runHelper({
      action: 'Prepare',
      source,
      target: source,
      journal,
      secondary,
      userProfile: root
    })
    expect(result.status, processError(result)).toBe(0)
    expect(existsSync(join(source, 'personal.txt'))).toBe(false)
    expect(readFileSync(join(secondary, 'personal.txt'), 'utf8')).toBe(secondary)

    const restored = runHelper({
      action: 'Restore', source, target: source, journal, secondary, userProfile: root
    })
    expect(restored.status, processError(restored)).toBe(0)
    expect(readFileSync(join(source, 'personal.txt'), 'utf8')).toBe(source)
    expect(readFileSync(join(secondary, 'personal.txt'), 'utf8')).toBe(secondary)
  })

  it('preserves a verified external current-user installation during all-users migration', () => {
    const root = makeTempRoot()
    const userProfile = join(root, 'profile')
    const source = join(root, 'Machine Kun')
    const secondary = join(root, 'external-drive', 'Kun')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(userProfile, { recursive: true })
    for (const directory of [source, secondary]) {
      mkdirSync(join(directory, 'resources'), { recursive: true })
      writeFileSync(join(directory, 'Kun.exe'), 'app')
    }
    writeFileSync(join(secondary, 'resources', 'app.asar'), 'packaged app')
    writeFileSync(join(secondary, 'personal.txt'), 'keep external content')

    const prepared = runHelper({
      action: 'Prepare', source, target: source, journal, secondary, userProfile
    })

    expect(prepared.status, processError(prepared)).toBe(0)
    expect(readFileSync(join(secondary, 'personal.txt'), 'utf8')).toBe('keep external content')
    expect(readFileSync(join(secondary, 'resources', 'app.asar'), 'utf8')).toBe('packaged app')

    const restored = runHelper({
      action: 'Restore', source, target: source, journal, secondary, userProfile
    })
    expect(restored.status, processError(restored)).toBe(0)
    expect(readFileSync(join(secondary, 'personal.txt'), 'utf8')).toBe('keep external content')
    expect(existsSync(journal)).toBe(false)
  })

  it('retires an unverifiable current-user source as a stale registration', () => {
    const root = makeTempRoot()
    const userProfile = join(root, 'profile')
    const source = join(root, 'Machine Kun')
    const secondary = join(root, 'other-app')
    const journal = join(root, 'recovery', 'journal.json')
    const resultPath = join(root, 'prepare-result.txt')
    mkdirSync(userProfile, { recursive: true })
    mkdirSync(join(source, 'resources'), { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(source, 'resources', 'app.asar'), 'packaged app')
    mkdirSync(join(secondary, 'resources'), { recursive: true })
    writeFileSync(join(secondary, 'Kun.exe'), 'app')
    writeFileSync(join(secondary, 'resources', 'keep.txt'), 'keep')

    const result = runHelper({
      action: 'Prepare', source, target: source, journal, secondary, userProfile, resultPath
    })

    expect(result.status, processError(result)).toBe(0)
    expect(readFileSync(resultPath, 'utf16le')).toBe('2')
    expect(readFileSync(join(secondary, 'Kun.exe'), 'utf8')).toBe('app')
    expect(readFileSync(join(secondary, 'resources', 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('keeps primary-source validation when primary and secondary share one directory', () => {
    const root = makeTempRoot()
    const userProfile = join(root, 'profile')
    const source = join(root, 'Shared Kun')
    const journal = join(root, 'recovery', 'journal.json')
    const resultPath = join(root, 'prepare-result.txt')
    mkdirSync(userProfile, { recursive: true })
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(source, 'personal.txt'), 'keep shared content')

    const prepared = runHelper({
      action: 'Prepare',
      source,
      secondary: source,
      target: source,
      journal,
      userProfile,
      resultPath
    })

    expect(prepared.status, processError(prepared)).toBe(0)
    expect(readFileSync(resultPath, 'utf16le')).toBe('0')
    expect(existsSync(join(source, 'personal.txt'))).toBe(false)
    expect(readFileSync(join(source, 'Kun.exe'), 'utf8')).toBe('app')

    const restored = runHelper({
      action: 'Restore', source, secondary: source, target: source, journal, userProfile
    })
    expect(restored.status, processError(restored)).toBe(0)
    expect(readFileSync(join(source, 'personal.txt'), 'utf8')).toBe('keep shared content')
  })

  it('rejects a verified-looking external secondary source reached through a reparse point', () => {
    const root = makeTempRoot()
    const userProfile = join(root, 'profile')
    const source = join(root, 'Machine Kun')
    const externalBacking = join(root, 'external-backing')
    const secondary = join(root, 'external-link')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(userProfile, { recursive: true })
    mkdirSync(join(source, 'resources'), { recursive: true })
    mkdirSync(join(externalBacking, 'resources'), { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(externalBacking, 'Kun.exe'), 'app')
    writeFileSync(join(externalBacking, 'resources', 'app.asar'), 'packaged app')
    symlinkSync(externalBacking, secondary, 'junction')

    const result = runHelper({
      action: 'Prepare', source, target: source, journal, secondary, userProfile
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('path contains a reparse point')
    expect(readFileSync(join(externalBacking, 'resources', 'app.asar'), 'utf8')).toBe('packaged app')
    expect(existsSync(journal)).toBe(false)
  })

  it('ignores a missing stale external current-user source during migration', () => {
    const root = makeTempRoot()
    const userProfile = join(root, 'profile')
    const source = join(root, 'Machine Kun')
    const secondary = join(root, 'missing-drive', 'Kun')
    const journal = join(root, 'recovery', 'journal.json')
    const resultPath = join(root, 'prepare-result.txt')
    mkdirSync(userProfile, { recursive: true })
    mkdirSync(join(source, 'resources'), { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')

    const prepared = runHelper({
      action: 'Prepare', source, target: source, journal, secondary, userProfile, resultPath
    })
    expect(prepared.status, processError(prepared)).toBe(0)
    expect(readFileSync(resultPath, 'utf16le')).toBe('2')
    expect(existsSync(secondary)).toBe(false)

    const restored = runHelper({
      action: 'Restore', source, target: source, journal, secondary, userProfile
    })
    expect(restored.status, processError(restored)).toBe(0)
    expect(existsSync(journal)).toBe(false)
  })

  it('rejects fallback cleanup when the source does not match its preservation journal', () => {
    const root = makeTempRoot()
    const source = join(root, 'DeepSeek GUI')
    const other = join(root, 'Other Electron App')
    const target = join(root, 'Kun')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(source, { recursive: true })
    mkdirSync(join(other, 'resources'), { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(source, 'notes.txt'), 'keep')
    writeFileSync(join(other, 'resources', 'keep.txt'), 'keep')

    const prepared = runHelper({ action: 'Prepare', source, target, journal })
    expect(prepared.status, processError(prepared)).toBe(0)
    const result = runHelper({ action: 'FallbackCleanup', source: other, target, journal })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('does not match the preservation journal')
    expect(readFileSync(join(other, 'resources', 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('rejects fallback cleanup without an application identity executable', () => {
    const root = makeTempRoot()
    const source = join(root, 'Other Electron App')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(join(source, 'resources'), { recursive: true })
    writeFileSync(join(source, 'resources', 'keep.txt'), 'keep')

    const result = runHelper({ action: 'FallbackCleanup', source, target: source, journal })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('no application identity executable')
    expect(readFileSync(join(source, 'resources', 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('retains the recovery directory and journal when restoration would overwrite a file', () => {
    const root = makeTempRoot()
    const source = join(root, 'Custom Install')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(source, 'personal.txt'), 'original')

    const prepared = runHelper({ action: 'Prepare', source, target: source, journal })
    expect(prepared.status, processError(prepared)).toBe(0)
    writeFileSync(join(source, 'personal.txt'), 'conflict')

    const restored = runHelper({ action: 'Restore', source, target: source, journal })
    expect(restored.status).not.toBe(0)
    expect(restored.stderr).toContain('conflicts with existing paths')
    expect(readFileSync(join(source, 'personal.txt'), 'utf8')).toBe('conflict')
    expect(existsSync(journal)).toBe(true)
    const journalData = readJournal(journal)
    expect(readFileSync(join(journalData.Records[0].Stash, 'content', 'personal.txt'), 'utf8')).toBe(
      'original'
    )
  })

  it('rejects a non-empty conflicting canonical target without changing either install', () => {
    const root = makeTempRoot()
    const source = join(root, 'DeepSeek GUI')
    const target = join(root, 'Kun')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(source, { recursive: true })
    mkdirSync(target, { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'legacy')
    writeFileSync(join(target, 'occupied.txt'), 'occupied')

    const result = runHelper({ action: 'Prepare', source, target, journal })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('cannot be merged safely')
    expect(readFileSync(join(source, 'Kun.exe'), 'utf8')).toBe('legacy')
    expect(readFileSync(join(target, 'occupied.txt'), 'utf8')).toBe('occupied')
    expect(existsSync(journal)).toBe(false)
  })

  it('rejects recognized application directory reparse points before migration prepare', () => {
    const root = makeTempRoot()
    const source = join(root, 'Kun')
    const externalResources = join(root, 'external-resources')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(source, { recursive: true })
    mkdirSync(externalResources, { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(externalResources, 'keep.txt'), 'keep')
    symlinkSync(externalResources, join(source, 'resources'), 'junction')

    const result = runHelper({ action: 'Prepare', source, target: source, journal })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Recognized application directory contains a reparse point')
    expect(readFileSync(join(source, 'Kun.exe'), 'utf8')).toBe('app')
    expect(readFileSync(join(externalResources, 'keep.txt'), 'utf8')).toBe('keep')
    expect(existsSync(journal)).toBe(false)
  })

  it('rejects nested reparse points inside recognized application directories', () => {
    const root = makeTempRoot()
    const source = join(root, 'Kun')
    const resources = join(source, 'resources')
    const externalResources = join(root, 'external-nested')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(resources, { recursive: true })
    mkdirSync(externalResources, { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(externalResources, 'keep.txt'), 'keep')
    symlinkSync(externalResources, join(resources, 'nested-link'), 'junction')

    const result = runHelper({ action: 'Prepare', source, target: source, journal })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Recognized application directory contains a reparse point')
    expect(readFileSync(join(source, 'Kun.exe'), 'utf8')).toBe('app')
    expect(readFileSync(join(externalResources, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('rejects install roots below a reparse-point ancestor', () => {
    const root = makeTempRoot()
    const externalParent = join(root, 'external-parent')
    const linkedParent = join(root, 'linked-parent')
    const source = join(linkedParent, 'Kun')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(join(externalParent, 'Kun'), { recursive: true })
    writeFileSync(join(externalParent, 'Kun', 'Kun.exe'), 'app')
    symlinkSync(externalParent, linkedParent, 'junction')

    const result = runHelper({ action: 'Prepare', source, target: source, journal })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('path contains a reparse point')
    expect(readFileSync(join(externalParent, 'Kun', 'Kun.exe'), 'utf8')).toBe('app')
  })

  it('rejects recognized application directories that are reparse points during cleanup', () => {
    const root = makeTempRoot()
    const source = join(root, 'Kun')
    const externalResources = join(root, 'external-resources')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(source, { recursive: true })
    mkdirSync(externalResources, { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app')
    writeFileSync(join(externalResources, 'keep.txt'), 'keep')
    symlinkSync(externalResources, join(source, 'resources'), 'junction')

    const result = runHelper({ action: 'FallbackCleanup', source, target: source, journal })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Recognized application directory contains a reparse point')
    expect(readFileSync(join(externalResources, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('rejects protected roots and reparse-point install roots', () => {
    const root = makeTempRoot()
    const journal = join(root, 'recovery', 'journal.json')
    const protectedResult = runHelper({
      action: 'Prepare',
      target: process.env.LOCALAPPDATA,
      journal
    })
    expect(protectedResult.status).not.toBe(0)
    expect(protectedResult.stderr).toContain('shared or protected root')

    const volumeRootResult = runHelper({
      action: 'Prepare',
      target: parse(root).root,
      journal
    })
    expect(volumeRootResult.status).not.toBe(0)

    const realSource = join(root, 'real-source')
    const linkedSource = join(root, 'linked-source')
    const target = join(root, 'Kun')
    mkdirSync(realSource, { recursive: true })
    writeFileSync(join(realSource, 'Kun.exe'), 'app')
    symlinkSync(realSource, linkedSource, 'junction')

    const linkedResult = runHelper({ action: 'Prepare', source: linkedSource, target, journal })
    expect(linkedResult.status).not.toBe(0)
    expect(linkedResult.stderr).toContain('reparse point')
    expect(readFileSync(join(realSource, 'Kun.exe'), 'utf8')).toBe('app')
  })

  it('rolls back FallbackCleanup without wiping files when a payload file is locked and records lock holders', async () => {
    const root = makeTempRoot()
    const source = join(root, 'KunAgent')
    const journal = join(root, 'recovery', 'journal.json')
    const diagnosticPath = join(root, 'recovery', 'diagnostic.log')
    mkdirSync(join(source, 'resources'), { recursive: true })
    writeFileSync(join(source, 'Kun.exe'), 'app binary')
    writeFileSync(join(source, 'ffmpeg.dll'), 'ffmpeg binary')
    writeFileSync(join(source, 'personal.txt'), 'keep user file')
    const lockedAsar = join(source, 'resources', 'app.asar')
    writeFileSync(lockedAsar, 'asar payload')

    const prepared = runHelper({ action: 'Prepare', source, target: source, journal, diagnosticPath })
    expect(prepared.status, processError(prepared)).toBe(0)
    expect(existsSync(join(source, 'personal.txt'))).toBe(false)

    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const lockScript = [
      '$ErrorActionPreference = "Stop"',
      '$stream = [IO.File]::Open($env:KUN_TEST_LOCK, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)',
      'try { [Console]::Out.WriteLine("LOCKED"); [Console]::Out.Flush(); [Console]::In.ReadLine() | Out-Null } finally { $stream.Dispose() }'
    ].join('; ')
    const locker = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', lockScript], {
      env: { ...process.env, KUN_TEST_LOCK: lockedAsar },
      stdio: ['pipe', 'pipe', 'pipe']
    })
    locker.stdin.on('error', () => undefined)
    try {
      await new Promise<void>((resolve, reject) => {
        let out = ''
        let err = ''
        const timer = setTimeout(() => reject(new Error(`Locker timed out: ${err}`)), 15_000)
        locker.stdout.on('data', (chunk) => {
          out += String(chunk)
          if (out.includes('LOCKED')) { clearTimeout(timer); resolve() }
        })
        locker.stderr.on('data', (chunk) => { err += String(chunk) })
        locker.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Locker exited early (${code}): ${err}`)) })
      })

      const cleaned = runHelper({ action: 'FallbackCleanup', source, target: source, journal, diagnosticPath })
      expect(cleaned.status).toBe(1)
      expect(cleaned.stderr).toContain('kept unchanged')
      expect(readFileSync(join(source, 'Kun.exe'), 'utf8')).toBe('app binary')
      expect(readFileSync(join(source, 'ffmpeg.dll'), 'utf8')).toBe('ffmpeg binary')
      expect(readFileSync(join(source, 'personal.txt'), 'utf8')).toBe('keep user file')
      expect(existsSync(journal)).toBe(false)
      expect(readdirSync(source).filter((name) => name.startsWith('.kun-cleanup-'))).toEqual([])
      expect(readdirSync(root).filter((name) => name.startsWith('.kun-cleanup-'))).toEqual([])
      const diag = readFileSync(diagnosticPath, 'utf8')
      expect(diag).toContain('CLEANUP_BLOCKED')
      expect(diag).toContain('CLEANUP_ROLLBACK outcome=restored')
      if (locker.pid) expect(diag).toContain(`pid=${locker.pid}`)
    } finally {
      await releaseChild(locker)
    }
    // FileShare.None is still held until the locker exits. Reading earlier is EBUSY.
    expect(readFileSync(lockedAsar, 'utf8')).toBe('asar payload')
  }, 60_000)

  it('keeps an in-place target directory open during FallbackCleanup and rolls back a busy legacy directory', async () => {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const holdCwd = async (dir: string) => {
      const child = spawn(powershell, [
        '-NoProfile', '-NonInteractive', '-Command',
        '[Console]::Out.WriteLine("READY"); [Console]::Out.Flush(); [Console]::In.ReadLine() | Out-Null'
      ], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] })
      child.stdin.on('error', () => undefined)
      await new Promise<void>((resolve, reject) => {
        let out = ''
        const timer = setTimeout(() => reject(new Error('CWD holder timed out')), 15_000)
        child.stdout.on('data', (chunk) => {
          out += String(chunk)
          if (out.includes('READY')) { clearTimeout(timer); resolve() }
        })
        child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`CWD holder exited (${code})`)) })
      })
      return child
    }

    const inPlaceRoot = makeTempRoot()
    const inPlaceSource = join(inPlaceRoot, 'KunAgent')
    const inPlaceJournal = join(inPlaceRoot, 'recovery', 'journal.json')
    mkdirSync(join(inPlaceSource, 'resources'), { recursive: true })
    writeFileSync(join(inPlaceSource, 'Kun.exe'), 'app')
    const inPlaceHolder = await holdCwd(inPlaceSource)
    try {
      expect(runHelper({ action: 'Prepare', source: inPlaceSource, target: inPlaceSource, journal: inPlaceJournal }).status).toBe(0)
      const cleaned = runHelper({ action: 'FallbackCleanup', source: inPlaceSource, target: inPlaceSource, journal: inPlaceJournal })
      expect(cleaned.status, processError(cleaned)).toBe(0)
      expect(existsSync(inPlaceSource)).toBe(true)
      expect(existsSync(join(inPlaceSource, 'Kun.exe'))).toBe(false)
    } finally {
      await releaseChild(inPlaceHolder)
    }

    const legacyRoot = makeTempRoot()
    const legacySource = join(legacyRoot, 'DeepSeek GUI')
    const legacyTarget = join(legacyRoot, 'Kun')
    const legacyJournal = join(legacyRoot, 'recovery', 'journal.json')
    mkdirSync(join(legacySource, 'resources'), { recursive: true })
    writeFileSync(join(legacySource, 'Kun.exe'), 'legacy app')
    const legacyHolder = await holdCwd(legacySource)
    try {
      expect(runHelper({ action: 'Prepare', source: legacySource, target: legacyTarget, journal: legacyJournal }).status).toBe(0)
      const cleaned = runHelper({ action: 'FallbackCleanup', source: legacySource, target: legacyTarget, journal: legacyJournal })
      expect(cleaned.status).toBe(1)
      expect(readFileSync(join(legacySource, 'Kun.exe'), 'utf8')).toBe('legacy app')
      expect(existsSync(legacyJournal)).toBe(false)
      expect(readdirSync(legacyRoot).filter((name) => name.startsWith('.kun-cleanup-'))).toEqual([])
    } finally {
      await releaseChild(legacyHolder)
    }
  }, 90_000)

  it('retires an empty stale cross-target journal during Prepare while failing closed when files or conflicts remain', () => {
    const root = makeTempRoot()
    const oldSource = join(root, 'KunAgent')
    const newTarget = join(root, 'Kun')
    const journal = join(root, 'recovery', 'journal.json')
    mkdirSync(oldSource, { recursive: true })
    writeFileSync(join(oldSource, 'Kun.exe'), 'old app')

    // Case 1: empty journal (no unknown user files) left from an aborted attempt at oldSource.
    const firstPrepare = runHelper({ action: 'Prepare', source: oldSource, target: oldSource, journal })
    expect(firstPrepare.status, processError(firstPrepare)).toBe(0)
    expect(existsSync(journal)).toBe(true)

    const retryDifferentTarget = runHelper({ action: 'Prepare', source: oldSource, target: newTarget, journal })
    expect(retryDifferentTarget.status, processError(retryDifferentTarget)).toBe(0)
    const updated = JSON.parse(readFileSync(journal, 'utf8').replace(/^\uFEFF/, '')) as { Target: string }
    expect(canonicalInstallerPath(updated.Target)).toBe(canonicalInstallerPath(newTarget))

    // Case 2: journal with preserved user file must fail closed on target mismatch.
    const rootWithFiles = makeTempRoot()
    const sourceWithFiles = join(rootWithFiles, 'KunAgent')
    const otherTarget = join(rootWithFiles, 'Kun')
    const journalWithFiles = join(rootWithFiles, 'recovery', 'journal.json')
    mkdirSync(sourceWithFiles, { recursive: true })
    writeFileSync(join(sourceWithFiles, 'Kun.exe'), 'old app')
    writeFileSync(join(sourceWithFiles, 'personal.txt'), 'keep me')
    expect(runHelper({ action: 'Prepare', source: sourceWithFiles, target: sourceWithFiles, journal: journalWithFiles }).status).toBe(0)
    const stash = readJournal(journalWithFiles).Records[0].Stash

    const blocked = runHelper({ action: 'Prepare', source: sourceWithFiles, target: otherTarget, journal: journalWithFiles })
    expect(blocked.status).not.toBe(0)
    expect(blocked.stderr).toContain('target does not match')
    expect(existsSync(journalWithFiles)).toBe(true)
    expect(readFileSync(join(stash, 'content', 'personal.txt'), 'utf8')).toBe('keep me')

    // Case 3: restore-conflict journal must never be auto-retired even if empty.
    const conflictJournal = join(makeTempRoot(), 'recovery', 'journal.json')
    const conflictSource = join(makeTempRoot(), 'OldKun')
    mkdirSync(conflictSource, { recursive: true })
    writeFileSync(join(conflictSource, 'Kun.exe'), 'old app')
    expect(runHelper({ action: 'Prepare', source: conflictSource, target: conflictSource, journal: conflictJournal }).status).toBe(0)
    const parsedConflict = JSON.parse(readFileSync(conflictJournal, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
    parsedConflict.Phase = 'restore-conflict'
    writeFileSync(conflictJournal, JSON.stringify(parsedConflict, null, 2), 'utf8')
    const blockedConflict = runHelper({
      action: 'Prepare',
      source: conflictSource,
      target: join(makeTempRoot(), 'NewKun'),
      journal: conflictJournal
    })
    expect(blockedConflict.status).not.toBe(0)
    expect(blockedConflict.stderr).toContain('target does not match')
    expect(existsSync(conflictJournal)).toBe(true)
  }, 60_000)
})
