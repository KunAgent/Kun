import { readBrowserStorageItem, removeBrowserStorageItem, writeBrowserStorageItem } from '../../lib/browser-storage'
import { artifactDirOf, parseArtifactMeta } from '../design-artifact-persistence'
import { normalizeDesignPersistenceWorkspaceRoot } from '../design-persistence-coordinator'
import { designArtifactVersionNumber, type DesignArtifact, type DesignArtifactVersion } from '../design-types'

// The workspace is user-editable. Neither a filename nor a workspace-supplied
// "receipt" proves admission. Only commit() writes this app-local journal.
export type Admission = {
  kind: 'html' | 'svg'
  artifactCreatedAt: string
  previousPath: string
  previousMax: number
  updatedAt: string
  version: DesignArtifactVersion
}

type Journal = { admissions: Admission[]; fallback?: DesignArtifact }
const volatile = new Map<string, Journal>()

export function journalKey(root: string, dir: string): string {
  return `kun.design.admissions.v1:${JSON.stringify([normalizeDesignPersistenceWorkspaceRoot(root), dir])}`
}

function numberOf(version: DesignArtifactVersion): number {
  return designArtifactVersionNumber(version) ?? 0
}

export function admissionFor(before: DesignArtifact, after: DesignArtifact): Admission {
  const version = after.versions[0]
  if (after.kind === 'canvas' || !version || version.relativePath !== after.relativePath) {
    throw new Error('Invalid admitted design version.')
  }
  return {
    kind: after.kind, artifactCreatedAt: before.createdAt, previousPath: before.relativePath,
    previousMax: Math.max(0, ...before.versions.map(numberOf)), updatedAt: after.updatedAt, version
  }
}

// The same path can be allocated again after a folder restore. Receipts are
// appended at admission; wall-clock timestamps are not a reliable ordering.
function latestByPath(items: Admission[]): Admission[] {
  const latest = new Map<string, Admission>()
  for (const item of items) {
    const key = JSON.stringify([item.artifactCreatedAt, item.version.relativePath])
    latest.delete(key)
    latest.set(key, item)
  }
  return [...latest.values()]
}

export function readJournal(key: string, dir: string, id: string): Journal {
  const pending = volatile.get(key)
  if (pending) return pending
  const raw = readBrowserStorageItem(key)
  if (raw) {
    try {
      const data = JSON.parse(raw) as Journal
      const admissions = data.admissions.filter(item => {
        const v = item?.version
        if (!v || typeof v.relativePath !== 'string' || typeof v.id !== 'string' ||
            typeof v.createdAt !== 'string' || typeof v.summary !== 'string' ||
            typeof item.updatedAt !== 'string' || typeof item.artifactCreatedAt !== 'string' ||
            typeof item.previousPath !== 'string' || artifactDirOf(item.previousPath) !== dir ||
            !Number.isSafeInteger(item.previousMax) || !['html', 'svg'].includes(item.kind)) return false
        const n = numberOf(v)
        return n > 0 && Number.isSafeInteger(n) && v.id === `${id}-v${n}` && v.relativePath === `${dir}/v${n}.${item.kind}`
      })
      const fallback = data.fallback && parseArtifactMeta(JSON.stringify(data.fallback), id, dir)
      return { admissions: latestByPath(admissions), ...(fallback ? { fallback } : {}) }
    } catch { /* Corrupt storage is not evidence of admission. */ }
  }
  return { admissions: [] }
}

export function saveJournal(key: string, journal: Journal): boolean {
  if (!journal.admissions.length) {
    volatile.delete(key)
    removeBrowserStorageItem(key)
    return true
  }
  const raw = JSON.stringify(journal)
  writeBrowserStorageItem(key, raw)
  if (readBrowserStorageItem(key) === raw) {
    volatile.delete(key)
    return true
  }
  // Quota/private storage failure: keep retrying for the life of this renderer.
  volatile.set(key, journal)
  return false
}

/** Exclusive creation proves any earlier copy at this path was removed.
 * Invalidate the old receipt even if this new reservation is later cancelled. */
export function retireReplacedSnapshot(root: string, artifact: DesignArtifact, path: string): void {
  const dir = artifactDirOf(path)
  const key = journalKey(root, dir)
  const journal = readJournal(key, dir, artifact.id)
  const admissions = journal.admissions.filter(old => old.version.relativePath !== path || !matchesArtifact(artifact, old))
  if (admissions.length !== journal.admissions.length) saveJournal(key, { ...journal, admissions })
}

export function matchesArtifact(artifact: DesignArtifact, item: Admission): boolean {
  return artifact.kind === item.kind && artifact.createdAt === item.artifactCreatedAt &&
    artifactDirOf(artifact.relativePath) === artifactDirOf(item.version.relativePath)
}

/** Keep selection independent of history order. A queued V4 can follow V3
 * even though both were prepared on V2. A late V3 cannot roll back V4, and
 * selecting a historical version while waiting must not be undone. */
export function mergeAdmission(live: DesignArtifact, item: Admission): DesignArtifact {
  if (!matchesArtifact(live, item)) return live
  const { version, previousPath, previousMax } = item
  const path = version.relativePath
  const existing = live.versions.find(v => v.relativePath === path)
  if (existing) {
    if (path !== previousPath || existing.createdAt !== version.createdAt || existing.initialClaimed) return live
    return {
      ...live, updatedAt: item.updatedAt,
      versions: live.versions.map(v => v === existing ? { ...v, ...version } : v)
    }
  }
  if (path === previousPath || live.versions.some(v => v.id === version.id)) return live
  const max = Math.max(0, ...live.versions.map(numberOf))
  const followsHead = max > previousMax
    ? designArtifactVersionNumber(live) === max
    : live.relativePath === previousPath
  const advance = followsHead && numberOf(version) > max
  const versions = [version, ...live.versions]
  if (numberOf(version) < max) versions.sort((a, b) => numberOf(b) - numberOf(a))
  return {
    ...live, versions,
    ...(advance ? { relativePath: path, updatedAt: item.updatedAt, previewStatus: 'pending' as const } : {})
  }
}
