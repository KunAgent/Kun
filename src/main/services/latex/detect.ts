import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { delimiter, join, posix, win32 } from 'node:path'
import type { LatexEngine, LatexTools } from '../../../shared/latex-project'
import { existingTinyTexBins, readManagedLatexBin } from './toolchain-paths'

export function validateLatexToolDirectory(
  toolDirectory = '',
  platform: NodeJS.Platform = process.platform
): string {
  const trimmed = toolDirectory.trim()
  if (!trimmed) return ''
  if (trimmed.includes('\0') || /^[\\/]{2}/.test(trimmed)) {
    throw new Error('LaTeX tool directory must be an absolute local path.')
  }
  const absolute = platform === 'win32'
    ? /^[A-Za-z]:[\\/]/.test(trimmed) && win32.isAbsolute(trimmed)
    : posix.isAbsolute(trimmed)
  if (!absolute) {
    throw new Error('LaTeX tool directory must be an absolute local path.')
  }
  return trimmed
}

export async function detectLatexTools(engine: LatexEngine, toolDirectory = '', managedRoot?: string): Promise<LatexTools> {
  const safeToolDirectory = validateLatexToolDirectory(toolDirectory)
  const [managed, tinytex] = await Promise.all([readManagedLatexBin(managedRoot), existingTinyTexBins()])
  const searchedPaths = [...new Set([safeToolDirectory, managed, ...String(process.env.PATH ?? '').split(delimiter),
    ...(process.platform === 'darwin' ? ['/Library/TeX/texbin', '/opt/homebrew/bin', '/usr/local/bin'] : []), ...tinytex].filter((value): value is string => !!value))]
  async function find(name: string): Promise<string | null> {
    for (const dir of searchedPaths) {
      const path = join(dir, process.platform === 'win32' ? `${name}.exe` : name)
      try { await access(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK); return path } catch { /* Try next tool directory. */ }
    }
    return null
  }
  const [latexmk, enginePath, synctex] = await Promise.all([find('latexmk'), find(engine), find('synctex')])
  return { latexmk, engine: enginePath, synctex, searchedPaths }
}
