import { paperSpaceRootKey } from '../../paper/paper-space-store'

const STORAGE_KEY = 'kun.mobile.paper.library'

/** Return the configured library entry matching `candidate` across slash/case/`~` aliases. */
export function matchMobilePaperLibrary(libraries: readonly string[], candidate: string): string {
  const trimmed = candidate.trim()
  if (!trimmed) return ''
  const targetKey = paperSpaceRootKey(trimmed)
  if (targetKey) {
    return libraries.find((library) => paperSpaceRootKey(library) === targetKey) ?? ''
  }
  return libraries.includes(candidate) ? candidate : ''
}

/** A phone-only preference; never writes desktop `write.paperMode.enabled` or activeLibrary. */
export function mobilePaperLibraryRoot(libraries: readonly string[], active: string): string {
  let preferred = ''
  try { preferred = window.sessionStorage.getItem(STORAGE_KEY) ?? '' } catch { /* private mode */ }
  const matchedPreferred = matchMobilePaperLibrary(libraries, preferred)
  if (matchedPreferred) return matchedPreferred
  const matchedActive = matchMobilePaperLibrary(libraries, active)
  if (matchedActive) return matchedActive
  return libraries.find((library) => Boolean(library.trim())) ?? ''
}

export function setMobilePaperLibraryRoot(root: string, libraries: readonly string[]): void {
  const matched = matchMobilePaperLibrary(libraries, root)
  if (!matched) return
  try { window.sessionStorage.setItem(STORAGE_KEY, matched) } catch { /* private mode */ }
}
