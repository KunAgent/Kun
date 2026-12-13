import {
  rm
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  canIgnoreRuntimeMigrationFsyncError,
  retryRuntimeMigrationMutation
} from './runtime-data-dir-migration'

const tempRoots: string[] = []

afterEach(async () => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()
    if (root) await rm(root, { recursive: true, force: true })
  }
})

describe('Windows migration retries', () => {
  it('retries transient Windows lock errors with bounded backoff', () => {
    const sleeps: number[] = []
    let attempts = 0
    retryRuntimeMigrationMutation(() => {
      attempts += 1
      if (attempts < 4) {
        const error = new Error('locked') as NodeJS.ErrnoException
        error.code = attempts === 1 ? 'EPERM' : attempts === 2 ? 'EBUSY' : 'EACCES'
        throw error
      }
    }, {
      platform: 'win32',
      sleep: (milliseconds) => sleeps.push(milliseconds)
    })
    expect(attempts).toBe(4)
    expect(sleeps).toEqual([0, 50, 150, 350])
  })

  it('treats Windows fsync platform denials as best-effort durability', () => {
    for (const code of ['EPERM', 'EBUSY', 'EACCES', 'EINVAL', 'ENOSYS', 'ENOTSUP']) {
      const error = new Error('fsync unavailable') as NodeJS.ErrnoException
      error.code = code
      expect(canIgnoreRuntimeMigrationFsyncError(error, 'win32')).toBe(true)
      expect(canIgnoreRuntimeMigrationFsyncError(error, 'linux')).toBe(false)
    }

    const unexpected = new Error('disk failed') as NodeJS.ErrnoException
    unexpected.code = 'EIO'
    expect(canIgnoreRuntimeMigrationFsyncError(unexpected, 'win32')).toBe(false)
  })
})
