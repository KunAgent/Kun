import type { PathLike } from 'node:fs'
import { afterEach, vi } from 'vitest'

const disk = vi.hoisted(() => {
  const defaultBytes = 100 * 1024 ** 3
  return { defaultBytes, availableBytes: defaultBytes }
})

// Keep file operations and path validation real while controlling available space.
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    async statfs(path: PathLike, options?: { bigint?: boolean }) {
      if (options?.bigint) {
        const stats = await fs.statfs(path, { bigint: true })
        return { ...stats, bavail: BigInt(disk.availableBytes) / stats.bsize }
      }
      const stats = await fs.statfs(path)
      return { ...stats, bavail: Math.floor(disk.availableBytes / stats.bsize) }
    }
  }
})

afterEach(() => { disk.availableBytes = disk.defaultBytes })

export function setAvailableDiskSpaceForTest(bytes: number): void {
  disk.availableBytes = bytes
}
