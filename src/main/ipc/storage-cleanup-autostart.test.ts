import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cancelStorageCleanupAutostart,
  scheduleStorageCleanupAutostart,
  shouldStartStorageCleanupInBackground
} from './storage-cleanup-autostart'

const tempDirs: string[] = []

async function makeTempEnv(): Promise<{ userDataDir: string; kunHomeDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'kun-storage-autostart-'))
  tempDirs.push(root)
  const userDataDir = join(root, 'userData')
  const kunHomeDir = join(root, '.kun')
  await mkdir(userDataDir, { recursive: true })
  await mkdir(kunHomeDir, { recursive: true })
  return { userDataDir, kunHomeDir }
}

afterEach(async () => {
  cancelStorageCleanupAutostart()
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('storage-cleanup autostart', () => {
  it('stays dormant when auto-cleanup is disabled and trash is empty', async () => {
    const env = await makeTempEnv()
    await expect(shouldStartStorageCleanupInBackground(env)).resolves.toBe(false)

    await writeFile(join(env.userDataDir, 'storage-cleanup.json'), JSON.stringify({ enabled: false }))
    await expect(shouldStartStorageCleanupInBackground(env)).resolves.toBe(false)
  })

  it('activates when auto-cleanup is enabled in storage-cleanup.json', async () => {
    const env = await makeTempEnv()
    await writeFile(join(env.userDataDir, 'storage-cleanup.json'), JSON.stringify({ enabled: true, olderThanDays: 30 }))
    await expect(shouldStartStorageCleanupInBackground(env)).resolves.toBe(true)
  })

  it('activates when trash entries exist so expired items still get purged', async () => {
    const env = await makeTempEnv()
    const trashRunDir = join(env.kunHomeDir, 'trash', 'storage-cleanup', 'run-1')
    await mkdir(trashRunDir, { recursive: true })
    await expect(shouldStartStorageCleanupInBackground(env)).resolves.toBe(true)
  })

  it('loads the lazy storage-cleanup group after delay only when needed', async () => {
    vi.useFakeTimers()
    const env = await makeTempEnv()
    const ensureLoaded = vi.fn(async () => undefined)

    scheduleStorageCleanupAutostart({
      ensureLoaded,
      getUserDataDir: () => env.userDataDir,
      kunHomeDir: env.kunHomeDir,
      delayMs: 1_000
    })

    await vi.advanceTimersByTimeAsync(1_000)
    expect(ensureLoaded).not.toHaveBeenCalled()

    await writeFile(join(env.userDataDir, 'storage-cleanup.json'), JSON.stringify({ enabled: true }))
    scheduleStorageCleanupAutostart({
      ensureLoaded,
      getUserDataDir: () => env.userDataDir,
      kunHomeDir: env.kunHomeDir,
      delayMs: 1_000
    })

    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => {
      expect(ensureLoaded).toHaveBeenCalledTimes(1)
    })
  })
})
