export type ResourceUsage = { totalBytes: number; availableBytes: number }

/** Whole-computer readings, not Kun's own usage. A failed reading is null. */
export type SystemResources = {
  memory: ResourceUsage | null
  /** Home volume on Unix, cache drive (or first selected drive) on Windows. */
  disk: ResourceUsage | null
  /** Windows only. Keep disconnected drives so their selection can be changed. */
  windowsDrives?: Record<string, ResourceUsage | null>
  /** Only the drive letter of Kun's browser cache, never the profile path. */
  cacheDrive?: string
}

/** Accept only plain drive designators, never paths supplied by storage or IPC. */
export function windowsDriveLetters(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const drives = value.filter((drive): drive is string => typeof drive === 'string' && /^[a-z]:$/i.test(drive))
  return [...new Set(drives.map(drive => drive.toUpperCase()))].sort()
}

/** The Kun cache drive is always first, without changing the user's saved choices. */
export function selectedWindowsDrives(value: unknown, cacheDrive?: string): string[] {
  const drives = windowsDriveLetters(value)
  if (cacheDrive && /^[A-Z]:$/.test(cacheDrive)) return [cacheDrive, ...drives.filter(id => id !== cacheDrive)]
  return drives.length ? drives : ['C:']
}

/** Bound the wait, not the underlying operation. Late responses cannot replace a newer result. */
export async function withResourceTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Resource operation timed out')), ms)
  })
  try {
    return await Promise.race([task, timeout])
  } finally {
    clearTimeout(timer)
  }
}
