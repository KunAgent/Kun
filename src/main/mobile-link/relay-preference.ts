import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const OWNER = /^[A-Za-z0-9_-]{1,128}$/

/**
 * Phones opt in; same-account computers opt out. Keep the records separate so stopping
 * the phone relay or signing out cannot erase a computer opt-out. Neither holds credentials.
 */
export class RelayPreference {
  constructor(private root: string) {}
  private file(owner: string, name = 'relay.json') {
    if (!OWNER.test(owner)) throw new Error('INVALID_OWNER')
    return join(this.root, owner, name)
  }
  async computerAllowed(owner: string) {
    try { await access(this.file(owner, 'computer-host.off')); return false }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
      throw error
    }
  }
  async setComputerAllowed(owner: string, allowed: boolean) {
    const file = this.file(owner, 'computer-host.off')
    if (allowed) return rm(file, { force: true })
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, '', { mode: 0o600 })
  }
  async remembered(owner: string): Promise<boolean> {
    try {
      return JSON.parse(await readFile(this.file(owner), 'utf8'))?.enabled === true
    } catch {
      return false
    }
  }
  async desktopRemembered(owner: string): Promise<boolean> {
    try { const value = JSON.parse(await readFile(this.file(owner), 'utf8')); return value?.enabled === true && value?.desktopAccess === true }
    catch { return false }
  }
  async remember(owner: string, desktopAccess = false) {
    const file = this.file(owner), temporary = file + '.' + randomUUID() + '.tmp'
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(temporary, JSON.stringify({ enabled: true, ...(desktopAccess ? { desktopAccess: true } : {}) }) + '\n', { mode: 0o600 })
    await rename(temporary, file)
  }
  async forget(owner: string) {
    await rm(this.file(owner), { force: true })
  }
}
