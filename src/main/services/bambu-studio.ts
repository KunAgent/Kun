import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { access, lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { dialog, shell, type BrowserWindow, type WebContents } from 'electron'
import type { ScultaPrintRequest, ScultaPrintStatus } from '../../shared/design-sculta'

type Receipt = { path: string; identity: BigIntStats; studio?: string }
const receipts = new WeakMap<WebContents, Map<string, Receipt>>()

/** Called only after an exclusive local 3MF/STL write, not for imported files. */
export function issuePrintReceipt(owner: WebContents, path: string, identity: BigIntStats): string {
  const files = receipts.get(owner) ?? new Map<string, Receipt>()
  if (files.size >= 64) files.delete(files.keys().next().value!)
  const token = randomBytes(16).toString('hex')
  files.set(token, { path, identity })
  receipts.set(owner, files)
  return token
}

async function unchanged({ path, identity }: Receipt): Promise<boolean> {
  try {
    if (!/\.(3mf|stl)$/i.test(path) || await realpath(path) !== path) return false
    const now = await lstat(path, { bigint: true })
    return now.isFile() && now.nlink === 1n && now.ino === identity.ino && now.dev === identity.dev &&
      now.size === identity.size && now.mtimeNs === identity.mtimeNs && now.ctimeNs === identity.ctimeNs
  } catch { return false }
}

// No PATH lookup, shell, file association, project settings or renderer-provided executable.
function installations(): string[] {
  if (process.platform === 'darwin') return ['/Applications/BambuStudio.app', '/Applications/Bambu Studio.app']
  if (process.platform === 'win32') {
    const root = process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files'
    return ['Bambu Studio', 'BambuStudio'].map(dir => join(root, dir, 'bambu-studio.exe'))
  }
  return process.platform === 'linux' ? ['/usr/bin/bambu-studio', '/usr/local/bin/bambu-studio', '/opt/bambustudio/bin/bambu-studio'] : []
}

const FLATPAK = '/usr/bin/flatpak'
const BAMBU_APP_ID = 'com.bambulab.BambuStudio'

async function hasFlatpakStudio(): Promise<boolean> {
  if (process.platform !== 'linux') return false
  try {
    if (await realpath(FLATPAK) !== FLATPAK) return false
    const stat = await lstat(FLATPAK)
    if (!stat.isFile() || stat.uid !== 0 || stat.mode & 0o022) return false
    await access(FLATPAK, constants.X_OK)
    await promisify(execFile)(FLATPAK, ['info', BAMBU_APP_ID], { cwd: homedir(), shell: false, timeout: 5_000 })
    return true
  } catch { return false }
}

async function validStudio(path: string, manual: boolean): Promise<boolean> {
  const mac = process.platform === 'darwin'
  const pattern = mac ? /^Bambu ?Studio\.app$/i : process.platform === 'win32' ? /^bambu-?studio\.exe$/i
    : /^bambu-?studio(?:[_-][\w.-]+\.AppImage|\.AppImage)?$/i
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || !pattern.test(basename(path))) return false
  try {
    if (await realpath(path) !== resolve(path)) return false
    const stat = await lstat(path)
    if (!manual && process.platform === 'linux' && (stat.uid !== 0 || stat.mode & 0o022)) return false
    if (mac) return stat.isDirectory() && (await lstat(join(path, 'Contents', 'Info.plist'))).isFile()
    await access(path, constants.X_OK)
    return stat.isFile()
  } catch { return false }
}

async function launch(studio: string, path: string): Promise<void> {
  // Hand off one model only. No slicing arguments, printer URIs or G-code.
  if (process.platform === 'darwin') {
    await promisify(execFile)('/usr/bin/open', ['-a', studio, path], { timeout: 15_000 })
    return
  }
  // Forward only the exported file through the Flatpak document portal.
  const args = studio === FLATPAK ? ['run', '--file-forwarding', BAMBU_APP_ID, '@@', path, '@@'] : [path]
  await new Promise<void>((done, reject) => {
    const child = spawn(studio, args, { cwd: homedir(), detached: true, stdio: 'ignore', shell: false })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); done() })
  })
}

export async function handoffSculta(
  { printToken, action }: ScultaPrintRequest, parent: BrowserWindow, current: () => boolean
): Promise<ScultaPrintStatus> {
  if (!current()) return 'canceled'
  const receipt = receipts.get(parent.webContents)?.get(printToken)
  if (!receipt || !await unchanged(receipt)) return 'changed'
  if (!current()) return 'canceled'
  try {
    if (action === 'reveal') {
      shell.showItemInFolder(receipt.path)
      return 'revealed'
    }
    let studio = receipt.studio
    if (action === 'choose') {
      const result = await dialog.showOpenDialog(parent, {
        title: 'Bambu Studio', properties: ['openFile', 'noResolveAliases'],
        filters: process.platform === 'linux' ? [] : [
          { name: 'Bambu Studio', extensions: [process.platform === 'darwin' ? 'app' : 'exe'] }
        ]
      })
      if (result.canceled || !current()) return 'canceled'
      studio = result.filePaths[0]
      if (!studio || !await validStudio(studio, true)) return 'failed'
    } else if (!studio || !await validStudio(studio, true)) {
      studio = undefined
      for (const candidate of installations()) {
        if (await validStudio(candidate, false)) { studio = candidate; break }
      }
      if (!studio && await hasFlatpakStudio()) studio = FLATPAK
    }
    if (!studio) return 'missing'
    if (!await unchanged(receipt)) return 'changed'
    if (!current()) return 'canceled'
    await launch(studio, receipt.path)
    if (action === 'choose') receipt.studio = studio
    return 'requested'
  } catch { return 'failed' }
}
