import { app } from 'electron'
import { workspacePreference } from '../../shared/workspace-cleanup'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const STORAGE_CLEANUP_AUTOSTART_DELAY_MS = 60_000

let pendingTimer: ReturnType<typeof setTimeout> | null = null
let quitHookInstalled = false

export async function shouldStartStorageCleanupInBackground(paths: {
  userDataDir: string
  kunHomeDir: string
}): Promise<boolean> {
  const configPath = join(paths.userDataDir, 'storage-cleanup.json')
  try {
    const raw = await readFile(configPath, 'utf8')
    const parsed = JSON.parse(raw) as { enabled?: unknown; pendingRunAt?: unknown; workspaceCleanup?: unknown } | null
    if (
      parsed &&
      typeof parsed === 'object' &&
      (workspacePreference(parsed.workspaceCleanup)?.consent || parsed.enabled === true || (typeof parsed.pendingRunAt === 'string' && parsed.pendingRunAt.length > 0))
    ) {
      return true
    }
  } catch {
    // Missing or unreadable config means auto-cleanup is not active yet.
  }

  const trashRoot = join(paths.kunHomeDir, 'trash', 'storage-cleanup')
  try {
    const entries = await readdir(trashRoot)
    if (entries.length > 0) return true
  } catch {
    // Missing trash directory means there is nothing waiting to expire.
  }

  return false
}

export function cancelStorageCleanupAutostart(): void {
  if (!pendingTimer) return
  clearTimeout(pendingTimer)
  pendingTimer = null
}

/**
 * Keeps the storage-cleanup IPC domain lazy on startup while ensuring users
 * with enabled auto-cleanup, a pending scheduled run, or expiring trash still
 * start the background scheduler without opening Settings -> Storage.
 */
export function scheduleStorageCleanupAutostart(options: {
  ensureLoaded: () => Promise<void>
  getUserDataDir?: () => string | null
  kunHomeDir?: string
  delayMs?: number
}): () => void {
  cancelStorageCleanupAutostart()

  if (!quitHookInstalled && typeof app?.once === 'function') {
    quitHookInstalled = true
    app.once('before-quit', () => {
      cancelStorageCleanupAutostart()
    })
  }

  const delayMs = options.delayMs ?? STORAGE_CLEANUP_AUTOSTART_DELAY_MS
  const getUserDataDir = options.getUserDataDir ?? (() => {
    try {
      return typeof app?.getPath === 'function' ? app.getPath('userData') : null
    } catch {
      return null
    }
  })
  const kunHomeDir = options.kunHomeDir ?? join(homedir(), '.kun')

  const timer = setTimeout(() => {
    if (pendingTimer === timer) pendingTimer = null
    const userDataDir = getUserDataDir()
    if (!userDataDir) return
    void shouldStartStorageCleanupInBackground({ userDataDir, kunHomeDir })
      .then((shouldStart) => (shouldStart ? options.ensureLoaded() : undefined))
      .catch((error) => {
        console.warn('[kun-gui] deferred storage cleanup autostart check failed', error)
      })
  }, delayMs)
  timer.unref?.()
  pendingTimer = timer

  return () => {
    if (pendingTimer === timer) {
      clearTimeout(timer)
      pendingTimer = null
    }
  }
}
