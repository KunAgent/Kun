import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { withExclusiveFileLock } from '../../../kun/src/adapters/file/exclusive-file-lock'
import {
  applyDailyNotesOrganizationMutation,
  dailyNotesOrganizationMutationSchema,
  dailyNotesOrganizationSnapshotSchema,
  emptyDailyNotesOrganization,
  findDailyNotesOrganizationIntegrityErrors,
  type DailyNotesOrganizationMutation,
  type DailyNotesOrganizationMutationResult,
  type DailyNotesOrganizationSnapshot
} from '../../shared/daily-notes-organization'
import { atomicWriteFile } from '../atomic-json-file'

/**
 * Local-sidecar store for Daily Notes groups, lists, tags and task
 * assignments. It lives inside the active notebook directory, so local and
 * account notebooks cannot see each other's organization; nothing here is
 * part of the cloud sync protocol.
 *
 * Every mutation is revision-checked and committed under one cross-process
 * file lock. The store only ever reads and writes its JSON sidecar: it never
 * opens, rewrites, creates or deletes a Daily Notes Markdown file.
 */

export const DAILY_NOTES_ORGANIZATION_FILE = 'daily-notes-organization.json'

const LOCK_FILE = '.daily-notes-organization.lock'

export class DailyNotesOrganizationStoreError extends Error {
  constructor(readonly code: 'corrupt-store', message: string) {
    super(message)
    this.name = 'DailyNotesOrganizationStoreError'
  }
}

export function dailyNotesOrganizationPath(directory: string): string {
  return join(resolve(directory), DAILY_NOTES_ORGANIZATION_FILE)
}

export class DailyNotesOrganizationStore {
  readonly directory: string

  constructor(directory: string) {
    this.directory = resolve(directory)
  }

  get path(): string {
    return join(this.directory, DAILY_NOTES_ORGANIZATION_FILE)
  }

  async read(): Promise<DailyNotesOrganizationSnapshot> {
    try {
      return await this.readUnlocked()
    } catch (error) {
      if (error instanceof DailyNotesOrganizationStoreError) throw error
      throw new Error('Unable to read Daily Notes organization')
    }
  }

  /**
   * Apply one typed change with compare-and-swap on `expectedRevision`.
   * A stale revision returns the current snapshot and writes nothing.
   * A malformed sidecar is reported and never overwritten.
   */
  async mutate(
    expectedRevision: number,
    input: DailyNotesOrganizationMutation
  ): Promise<DailyNotesOrganizationMutationResult> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new Error('Invalid organization revision')
    }
    const parsed = dailyNotesOrganizationMutationSchema.safeParse(input)
    if (!parsed.success) {
      return {
        status: 'rejected',
        code: 'invalid-mutation',
        message: 'The organization change is invalid'
      }
    }
    try {
      return await withExclusiveFileLock<DailyNotesOrganizationMutationResult>(
        join(this.directory, LOCK_FILE),
        async () => {
          const current = await this.readUnlocked()
          if (current.revision !== expectedRevision) return { status: 'conflict', snapshot: current }
          const beforeCommit = JSON.stringify(current)
          const result = applyDailyNotesOrganizationMutation(current, parsed.data)
          if (result.status === 'rejected') return result
          if (!result.changed) return { status: 'saved', snapshot: result.snapshot, changed: false }
          const next = dailyNotesOrganizationSnapshotSchema.safeParse({
            ...result.snapshot,
            revision: current.revision + 1
          })
          if (!next.success) {
            return {
              status: 'rejected',
              code: 'invalid-mutation',
              message: 'The organization change exceeds the storage limits'
            }
          }
          if (findDailyNotesOrganizationIntegrityErrors(next.data).length > 0) {
            throw new Error('Organization mutation produced an invalid snapshot')
          }
          // The lock only serializes cooperating writers; never overwrite a
          // manual or out-of-process edit made while this mutation was running.
          const latest = await this.readUnlocked()
          if (JSON.stringify(latest) !== beforeCommit) return { status: 'conflict', snapshot: latest }
          await atomicWriteFile(this.path, `${JSON.stringify(next.data, null, 2)}\n`)
          return { status: 'saved', snapshot: next.data, changed: true }
        }
      )
    } catch (error) {
      if (error instanceof DailyNotesOrganizationStoreError) throw error
      throw new Error('Unable to save Daily Notes organization')
    }
  }

  private async readUnlocked(): Promise<DailyNotesOrganizationSnapshot> {
    let raw: string
    try {
      raw = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyDailyNotesOrganization()
      throw error
    }
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      throw new DailyNotesOrganizationStoreError(
        'corrupt-store',
        'The Daily Notes organization sidecar is malformed. Restore or remove it before saving; it was not overwritten.'
      )
    }
    const parsed = dailyNotesOrganizationSnapshotSchema.safeParse(value)
    if (!parsed.success) {
      throw new DailyNotesOrganizationStoreError(
        'corrupt-store',
        'The Daily Notes organization sidecar has an unsupported shape. Restore or remove it before saving; it was not overwritten.'
      )
    }
    if (findDailyNotesOrganizationIntegrityErrors(parsed.data).length > 0) {
      throw new DailyNotesOrganizationStoreError(
        'corrupt-store',
        'The Daily Notes organization sidecar has broken references. It was not overwritten.'
      )
    }
    return parsed.data
  }
}
