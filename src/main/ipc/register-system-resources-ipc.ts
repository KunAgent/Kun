import { ipcMain, session, type BrowserWindow, type SystemMemoryInfo } from 'electron'
import { execFile } from 'node:child_process'
import { statfs } from 'node:fs/promises'
import { homedir } from 'node:os'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import { selectedWindowsDrives, windowsDriveLetters, withResourceTimeout, type ResourceUsage, type SystemResources } from '../../shared/system-resources'
import { assertTrustedWorkbenchSender } from './app-ipc-handler-utils'

type MemoryReading = Pick<SystemMemoryInfo, 'total' | 'free'> &
  Partial<Pick<SystemMemoryInfo, 'fileBacked' | 'purgeable'>> & { available?: number }

/** `free` excludes reclaimable cache on macOS and Linux, which would read as a nearly full computer. */
export function memoryUsage(info: MemoryReading): ResourceUsage {
  const available = info.available ?? info.free + (info.fileBacked ?? 0) + (info.purgeable ?? 0)
  return { totalBytes: info.total * 1024, availableBytes: Math.min(info.total, available) * 1024 }
}

// Run only when opening the picker. Avoid probing network shares and empty optical drives.
export async function listSystemDrives(): Promise<string[]> {
  if (process.platform !== 'win32') return []
  const powershell = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const command = "[System.IO.DriveInfo]::GetDrives() | Where-Object { ($_.DriveType -in 'Fixed','Removable') -and $_.IsReady } | ForEach-Object { $_.Name.Substring(0, 2) }"
  try {
    const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, timeout: 5_000, maxBuffer: 16_384 })
    return windowsDriveLetters(stdout.split(/\s+/))
  } catch {
    return []
  }
}

async function diskUsage(path: string): Promise<ResourceUsage | null> {
  try {
    const { blocks, bavail, bsize } = await statfs(path)
    return { totalBytes: blocks * bsize, availableBytes: bavail * bsize }
  } catch {
    return null
  }
}

// A slow or disconnected volume must not stall memory and other drives, or queue more reads.
const pending = new Map<string, Promise<ResourceUsage | null>>()
function readVolume(path: string): Promise<ResourceUsage | null> {
  const existing = pending.get(path)
  if (existing) return existing
  const task = diskUsage(path).finally(() => pending.delete(path))
  const reading = withResourceTimeout(task, 2_000).catch(() => null)
  pending.set(path, reading)
  return reading
}

export async function readSystemResources(requested?: unknown): Promise<SystemResources> {
  let memory: ResourceUsage | null = null
  try { memory = memoryUsage(process.getSystemMemoryInfo()) } catch { /* Disk readings remain useful. */ }
  if (process.platform !== 'win32') return { memory, disk: await readVolume(homedir()) }

  const cacheDrive = session.defaultSession.storagePath?.match(/^[a-z]:(?=[\\/])/i)?.[0].toUpperCase()
  const drives = selectedWindowsDrives(requested, cacheDrive)
  const readings = await Promise.all(drives.map(drive => readVolume(drive + '\\')))
  const windowsDrives = Object.fromEntries(drives.map((drive, index) => [drive, readings[index]]))
  return { memory, disk: readings[0], windowsDrives, cacheDrive }
}

export function registerSystemResourcesIpc(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle('system-resources:get', (event, drives: unknown) => {
    assertTrustedWorkbenchSender(event, getMainWindow)
    return readSystemResources(drives)
  })
  ipcMain.handle('system-resources:list-drives', (event) => {
    assertTrustedWorkbenchSender(event, getMainWindow)
    return listSystemDrives()
  })
  // Do not load Settings' cleanup group: registration also starts the workspace scheduler.
  ipcMain.handle('system-resources:clear-browser-caches', (event) => {
    assertTrustedWorkbenchSender(event, getMainWindow)
    return import('../services/storage-cleanup/browser-caches').then(({ clearBrowserCachesOnly }) => clearBrowserCachesOnly(true))
  })
}
