import { assertLegacyStoreRoot } from '../../../../kun/src/shared/native-store-boundary.js'
import { randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { intactWorkspaceEntry, verifyWorkspaceDestination, type WorkspaceJournal } from './workspace-trash'
import type { StorageTrashRestoreResult, StorageTrashRun, StorageTrashSummary } from '../../../shared/storage-cleanup'

/**
 * Cleanup trash: every file the cleaner removes is first moved under
 * `<root>/<runId>/files/<n>` with a manifest that remembers where it came
 * from. Runs expire after the configured number of days and are then deleted
 * for real. Restore only puts an entry back when nothing has taken its place.
 */

type TrashEntry = { original: string; stored: string; bytes: number }
type TrashManifest = { runId: string; createdAt: string; expiresAt: string; entries: TrashEntry[]; workspace?: WorkspaceJournal }
type FoundRun = { dir: string; manifest: TrashManifest; workspace: boolean; protected: boolean }

const MANIFEST = 'manifest.json'
let nextRunSequence = 0
let nextManifestTempSequence = 0

async function writeManifestAtomic(dir: string, data: TrashManifest): Promise<void> {
  const target = join(dir, MANIFEST)
  const temp = join(dir, `.${MANIFEST}.${process.pid}.${++nextManifestTempSequence}.tmp`)
  await writeFile(temp, JSON.stringify(data, null, 2), 'utf8')
  try {
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !rel.startsWith(sep)
}

async function assertVacant(path: string): Promise<void> {
  try {
    await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  throw Object.assign(new Error('The original path is occupied; the entry was kept in the cleanup trash.'), { code: 'EEXIST' })
}

export class StorageTrash {
  constructor(
    private readonly root: string,
    private readonly now: () => Date = () => new Date(),
    private readonly dataDir?: string,
    private readonly outputTemp?: string
  ) {}

  private checkGeneration(): void {
    if (this.dataDir) assertLegacyStoreRoot(this.dataDir)
  }

  /** Start a run; `move` relocates one path into it, `commit` writes the manifest. */
  async begin(trashDays: number, shouldContinue: () => boolean = () => true): Promise<{
    runId: string
    move: (path: string, bytes: number) => Promise<boolean>
    commit: () => Promise<number>
  }> {
    this.checkGeneration()
    const createdAt = this.now()
    const runId = `${createdAt.toISOString().replace(/[:.]/g, '-')}-${++nextRunSequence}-${randomUUID().slice(0, 8)}`
    const runDir = join(this.root, runId)
    const entries: TrashEntry[] = []
    let nextEntrySequence = 0
    const manifest = (): TrashManifest => ({
      runId,
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(createdAt.getTime() + trashDays * 86_400_000).toISOString(),
      entries
    })
    return {
      runId,
      move: async (path, bytes) => {
        const source = resolve(path)
        if (isInside(source, this.root) || source === resolve(this.root)) return false
        const stored = join('files', String(nextEntrySequence++))
        const target = join(runDir, stored)
        await mkdir(dirname(target), { recursive: true })
        if (!shouldContinue()) return false
        this.checkGeneration()
        try {
          await rename(source, target)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
          if (!shouldContinue()) return false
          try {
            await cp(source, target, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true })
          } catch (copyError) {
            await rm(target, { recursive: true, force: true }).catch(() => undefined)
            throw copyError
          }
          try {
            this.checkGeneration()
          } catch (error) {
            await rm(target, { recursive: true, force: true })
            throw error
          }
          if (!shouldContinue()) {
            await rm(target, { recursive: true, force: true })
            return false
          }
          await rm(source, { recursive: true, force: true })
        }
        entries.push({ original: source, stored, bytes })
        // Persist after every move so a crash mid-run still leaves a restorable manifest.
        await writeManifestAtomic(runDir, manifest())
        return true
      },
      commit: async () => {
        if (entries.length === 0) {
          await rm(runDir, { recursive: true, force: true })
          return 0
        }
        await writeManifestAtomic(runDir, manifest())
        return entries.length
      }
    }
  }

  async summary(): Promise<StorageTrashSummary> {
    const runs = (await this.manifests()).map(({ manifest, workspace, protected: held }): StorageTrashRun => ({
      ...(workspace ? { workspace: true, protected: held, original: manifest.entries[0]?.original } : {}),
      runId: manifest.runId,
      createdAt: manifest.createdAt,
      expiresAt: manifest.expiresAt,
      entries: manifest.entries.length,
      bytes: manifest.entries.reduce((sum, entry) => sum + entry.bytes, 0)
    })).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return {
      runs,
      bytes: runs.reduce((sum, run) => sum + run.bytes, 0),
      entries: runs.reduce((sum, run) => sum + run.entries, 0)
    }
  }

  /** Move a run's entries back; entries whose original path is occupied stay in the trash. */
  async restore(runId: string, alternateFolder?: string): Promise<StorageTrashRestoreResult> {
    this.checkGeneration()
    const found = (await this.manifests()).find((item) => item.manifest.runId === runId)
    if (!found) return { restored: 0, kept: 0, failures: [] }
    const remaining: TrashEntry[] = []
    const failures: StorageTrashRestoreResult['failures'] = []
    let restored = 0
    for (const entry of found.manifest.entries) {
      const source = join(found.dir, entry.stored)
      try {
        this.checkGeneration()
        let destination = entry.original
        if (found.workspace) {
          if (alternateFolder) {
            const parent = await realpath(alternateFolder)
            const root = await realpath(this.root)
            if (root === parent || isInside(root, parent) || !await lstat(parent).then(s => s.isDirectory())) throw new Error('Invalid recovery folder')
            destination = join(parent, `recovered-${basename(entry.original)}`)
          } else {
            await verifyWorkspaceDestination(this.root, found.dir, entry.original, found.manifest.workspace, this.outputTemp)
          }
        } else {
          if (alternateFolder) throw new Error('Only workspace entries can be redirected')
          await mkdir(dirname(destination), { recursive: true })
        }
        await assertVacant(destination)
        this.checkGeneration()
        try {
          await rename(source, destination)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
          // Stage on the destination volume: a failed copy must not leave a partial original.
          const staging = await mkdtemp(join(dirname(destination), '.kun-storage-restore-'))
          try {
            const staged = join(staging, 'entry')
            await cp(source, staged, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true })
            if (found.workspace && !alternateFolder) await verifyWorkspaceDestination(this.root, found.dir, destination, found.manifest.workspace, this.outputTemp)
            await assertVacant(destination)
            this.checkGeneration()
            await rename(staged, destination)
          } finally {
            await rm(staging, { recursive: true, force: true })
          }
          // Do not remove the only restorable copy until the complete destination is in place.
          await rm(source, { recursive: true, force: true })
        }
        restored += 1
      } catch (error) {
        remaining.push(entry)
        failures.push({
          path: entry.original,
          code: (error as NodeJS.ErrnoException).code ?? 'UNKNOWN',
          message: error instanceof Error ? error.message : String(error)
        })
      }
    }
    if (remaining.length === 0) await rm(found.dir, { recursive: true, force: true })
    else if (!found.workspace) await writeManifestAtomic(found.dir, { ...found.manifest, entries: remaining })
    return { restored, kept: remaining.length, failures }
  }

  async purgeExpired(): Promise<number> {
    const now = this.now().getTime()
    let removed = 0
    for (const { manifest, dir, protected: held, workspace } of await this.manifests()) {
      const expiresAtMs = Date.parse(manifest.expiresAt)
      if (held || !Number.isFinite(expiresAtMs) || expiresAtMs > now) continue
      if (workspace && !await intactWorkspaceEntry(dir, manifest.workspace)) continue
      await rm(dir, { recursive: true, force: true })
      removed += 1
    }
    return removed
  }

  async empty(): Promise<void> {
    for (const { dir, protected: held } of await this.manifests()) if (!held) await rm(dir, { recursive: true, force: true })
  }

  private async manifests(): Promise<FoundRun[]> {
    const names = await readdir(this.root, { withFileTypes: true }).catch(() => [])
    const result: FoundRun[] = []
    for (const item of names) {
      if (!item.isDirectory()) continue
      const name = item.name
      const dir = join(this.root, name)
      const workspace = name.startsWith('workspace-')
      const pending = workspace && await lstat(join(dir, 'manifest.pending')).then(s => s.isFile(), () => false)
      try {
        const path = join(dir, pending ? 'manifest.pending' : MANIFEST)
        if (!(await lstat(path)).isFile()) continue
        const manifest = JSON.parse(await readFile(path, 'utf8')) as TrashManifest
        if (manifest.runId !== name || !Array.isArray(manifest.entries) || !manifest.entries.every(entry =>
          typeof entry.original === 'string' && isAbsolute(entry.original) && typeof entry.stored === 'string' &&
          isInside(dir, join(dir, entry.stored)) && Number.isFinite(entry.bytes))) continue
        if (workspace) {
          if (manifest.entries.length !== 1 || manifest.entries[0]?.stored !== 'entry') continue
          // A journal before the move (or after rollback) has no data to recover.
          const info = await lstat(join(dir, 'entry'))
          if (!info.isFile() && !info.isDirectory()) continue
        }
        result.push({ dir, manifest, workspace, protected: workspace && (pending || !await intactWorkspaceEntry(dir, manifest.workspace)) })
      } catch {
        // A torn manifest is left alone; its files are still on disk for manual recovery.
      }
    }
    return result
  }
}
