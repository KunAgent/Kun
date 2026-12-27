import { session } from 'electron'
import { join } from 'node:path'
import { withResourceTimeout } from '../../../shared/system-resources'
import { walkBytes } from './disk-usage'

let clearing = false

/** Measure only the two caches we clear, never total system free space or unrelated profile data. */
async function cacheBytes(browser: Electron.Session): Promise<number | null> {
  const controller = new AbortController()
  try {
    if (!browser.storagePath) return null
    // Use the same logical sizes on both sides, not a partial du or a best-effort scan.
    const [http, code] = await withResourceTimeout(Promise.all([
      browser.getCacheSize(),
      walkBytes(join(browser.storagePath, 'Code Cache'), 16, { strict: true, signal: controller.signal })
    ]), 2_000)
    return Number.isSafeInteger(http) && http >= 0 && Number.isSafeInteger(http + code) ? http + code : null
  } catch {
    return null
  } finally {
    controller.abort()
  }
}

/** Shared with Settings, which already measures usage. No runtime, trash, or scheduler access. */
export async function clearBrowserCachesOnly(measure: boolean): Promise<number | null> {
  if (clearing) throw new Error('A cache cleanup is already running.')
  clearing = true
  try {
    const browser = session.defaultSession
    const before = measure ? await cacheBytes(browser) : null
    await browser.clearCache()
    await browser.clearCodeCaches({})
    if (before === null) return null
    const after = await cacheBytes(browser)
    if (after === null) return null
    // Only an empty cache warrants “nothing to clear”. Refilled caches still completed.
    if (before === 0 && after === 0) return 0
    return before > after ? before - after : null
  } finally {
    clearing = false
  }
}
