import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { computerDesktopScopes, type MobileLinkScope } from '../../shared/mobile-link-scopes'

// Consult the local restriction only when a grant first appears. A stored choice
// can narrow the current defaults, never authorize an account or create a grant.
export class ComputerGrantPreferences {
  constructor(private readonly root: string) {}
  // Local restriction of the account link. No selected window ID is persisted.
  readonly windowPreference = {
    restricted: () => {
      try { statSync(join(this.root, 'desktop-window-only')); return true }
      catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT' }
    },
    set: (restricted: boolean) => {
      const file = join(this.root, 'desktop-window-only')
      if (!restricted) return rmSync(file, { force: true })
      mkdirSync(this.root, { recursive: true, mode: 0o700 })
      writeFileSync(file, '', { mode: 0o600 })
    }
  }
  readonly unlockPreference = {
    allowed: () => {
      try { statSync(join(this.root, 'mac-unlock.off')); return false }
      catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' }
    },
    set: (enabled: boolean) => {
      const file = join(this.root, 'mac-unlock.off')
      if (enabled) return rmSync(file, { force: true })
      mkdirSync(this.root, { recursive: true, mode: 0o700 })
      writeFileSync(file, '', { mode: 0o600 })
    }
  }
  private file(owner: string, peer: string, grant: string) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(owner)) throw Error('INVALID_OWNER')
    const key = createHash('sha256').update(JSON.stringify([peer, grant])).digest('hex')
    return join(this.root, owner, 'computer-permissions', key + '.json')
  }
  restrict(owner: string, peer: string, grant: string, defaults: MobileLinkScope[]) {
    try {
      const saved = computerDesktopScopes(JSON.parse(readFileSync(this.file(owner, peer, grant), 'utf8')))
      return defaults.filter(scope => saved.includes(scope))
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? defaults : []
    }
  }
  save(owner: string, peer: string, grant: string, scopes: MobileLinkScope[]) {
    const file = this.file(owner, peer, grant), temporary = file + '.' + randomUUID() + '.tmp'
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(temporary, JSON.stringify(computerDesktopScopes(scopes)), { mode: 0o600, flag: 'wx' })
    renameSync(temporary, file)
  }
}
