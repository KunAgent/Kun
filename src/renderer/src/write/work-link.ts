/**
 * Link target resolution for the Work markdown editor. Pure classification — actual filesystem checks go through
 * `window.kunGui.resolveWorkspaceFile` so workspace-boundary rules stay in
 * the main process.
 */
import {
  isExplicitWriteResourceUrl,
  resolveWriteMarkdownResourcePath
} from '@shared/write-markdown-resource'

import { workHeadingSlug, workLineRange } from './work-headings'
export { workHeadingSlug } from './work-headings'

export type WorkLinkTarget =
  | { kind: 'external'; url: string }
  | { kind: 'anchor'; slug: string }
  | { kind: 'workspace-file'; path: string; slug?: string; line?: number; lineEnd?: number; page?: number }
  | { kind: 'invalid'; reason: string }

export const encodeWorkPath = (value: string): string => value.split('/').map((part) =>
  encodeURIComponent(part).replaceAll('(', '%28').replaceAll(')', '%29')).join('/')

export function relativeWorkLink(from: string, to: string): string {
  const parts = normalizeSlashes(from).split('/').slice(0, -1)
  const dest = normalizeSlashes(to).split('/')
  let i = 0
  while (i < parts.length && i < dest.length - 1 && parts[i] === dest[i]) i++
  return '../'.repeat(parts.length - i) + encodeWorkPath(dest.slice(i).join('/'))
}

function normalizeSlashes(value: string): string {
  return value.replaceAll('\\', '/')
}

function isInsideRoot(path: string, workspaceRoot: string): boolean {
  const root = normalizeSlashes(workspaceRoot).replace(/\/+$/, '')
  const normalized = normalizeSlashes(path)
  return normalized === root || normalized.startsWith(`${root}/`)
}

/**
 * `href` forms handled:
 * - `scheme:…` (`https:`, `mailto:`, …) → external (`file:` is rejected)
 * - `#heading` → in-document anchor
 * - `path`, `path#heading`, `path#L12`, `#L1-L2` → workspace file (resolved against
 *   the current file's directory; must stay inside `workspaceRoot`)
 */
export function resolveWorkLinkTarget(
  href: string,
  filePath: string | null | undefined,
  workspaceRoot: string | null | undefined
): WorkLinkTarget {
  const value = href.trim()
  if (!value) return { kind: 'invalid', reason: 'empty' }

  if (isExplicitWriteResourceUrl(value)) {
    if (value.toLowerCase().startsWith('file:')) {
      return { kind: 'invalid', reason: 'file-url' }
    }
    return { kind: 'external', url: value }
  }

  const [pathnamePart, hashPart] = value.split('#', 2)
  const pathname = pathnamePart.split('?')[0].trim()
  const fragment = decodeURIComponentSafe(hashPart ?? '')
  const range = workLineRange(fragment)
  if (range === null) return { kind: 'invalid', reason: 'invalid-line' }
  if (!pathname && !range) {
    const slug = workHeadingSlug(fragment)
    return slug ? { kind: 'anchor', slug } : { kind: 'invalid', reason: 'empty-anchor' }
  }
  if (!filePath || !workspaceRoot) return { kind: 'invalid', reason: 'no-workspace' }
  if (!isInsideRoot(filePath, workspaceRoot)) return { kind: 'invalid', reason: 'outside-workspace' }
  if (!pathname && range) return { kind: 'workspace-file', path: filePath, ...range }

  const pageMatch = fragment.match(/^page=(\d+)$/)
  const page = pageMatch ? Number(pageMatch[1]) : undefined
  const slug = hashPart !== undefined && !range && !pageMatch ? workHeadingSlug(fragment) : undefined
  if (slug === '') return { kind: 'invalid', reason: 'empty-anchor' }

  // A copied heading is repository-relative; ordinary links are relative
  // to the source file. Split first so a literal %23 in a filename survives.
  const decoded = decodeURIComponentSafe(pathname)
  if (/\\|:|\p{Cc}|^\/\//u.test(decoded)) return { kind: 'invalid', reason: 'unresolvable' }
  const root = normalizeSlashes(workspaceRoot).replace(/\/+$/, '')
  const parts = decoded.startsWith('/') ? [] : normalizeSlashes(filePath).slice(root.length + 1).split('/').slice(0, -1)
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (!parts.length) return { kind: 'invalid', reason: 'outside-workspace' }
    else parts.pop()
  }
  const resolved = parts.length ? `${root}/${parts.join('/')}` : undefined
  if (!resolved) return { kind: 'invalid', reason: 'unresolvable' }
  if (!isInsideRoot(resolved, workspaceRoot)) {
    return { kind: 'invalid', reason: 'outside-workspace' }
  }
  return { kind: 'workspace-file', path: resolved, slug, ...range, page }
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Resolve a wiki-link `[[target]]` to a workspace file. The target may be
 * a path relative to the current file's directory or a bare note name; in
 * the bare-name case callers should fall back to a workspace search. */
export function resolveWikiLinkFilePath(
  target: string,
  filePath: string | null | undefined,
  workspaceRoot: string | null | undefined
): { path: string; bareName: boolean } | null {
  const value = target.trim()
  if (!value || !filePath || !workspaceRoot) return null
  const bareName = !value.includes('/')
  const candidate = bareName ? `${value}.md` : value
  const resolved = resolveWriteMarkdownResourcePath(candidate, filePath)
  if (resolved && isInsideRoot(resolved, workspaceRoot)) {
    return { path: resolved, bareName }
  }
  if (!bareName) return null
  // Bare names also resolve from the workspace root.
  const joined = normalizeSlashes(`${workspaceRoot.replace(/\/+$/, '')}/${candidate}`)
  return isInsideRoot(joined, workspaceRoot) ? { path: joined, bareName } : null
}
