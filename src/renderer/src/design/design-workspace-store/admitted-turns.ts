import { artifactDirOf, artifactMetaPathOf, parseArtifactMeta, serializeArtifactMeta } from '../design-artifact-persistence'
import { pendingDesignFileOperation, writeDesignWorkspaceFile } from '../design-persistence-coordinator'
import type { DesignArtifact } from '../design-types'
import { wasDesignArtifactRemoved, wasDesignDocumentRemoved } from '../design-workspace-registry'
import {
  admissionFor, journalKey, matchesArtifact, mergeAdmission, readJournal, saveJournal, type Admission
} from './admission-journal'
import type { reserveTurnVersion } from './turn-reservation'

function removed(root: string, dir: string, id: string): boolean {
  const parts = dir.split('/')
  return wasDesignArtifactRemoved(root, id) || (parts.length === 3 && wasDesignDocumentRemoved(root, parts[1]))
}

function contains(artifact: DesignArtifact, item: Admission): boolean {
  return matchesArtifact(artifact, item) && artifact.versions.some(v =>
    v.relativePath === item.version.relativePath && v.createdAt === item.version.createdAt &&
    (!item.version.initialClaimed || v.initialClaimed))
}

// A newer admission can arrive during IPC. Acknowledge only what actually
// made it to disk, not the entire (possibly newer) journal.
function acknowledge(root: string, artifact: DesignArtifact, missing: Admission[] = []): void {
  const dir = artifactDirOf(artifact.relativePath)
  const key = journalKey(root, dir)
  const journal = readJournal(key, dir, artifact.id)
  if (!journal.admissions.length) return
  const admissions = journal.admissions.filter(item => !contains(artifact, item) && !missing.some(old =>
    old.artifactCreatedAt === item.artifactCreatedAt && old.version.relativePath === item.version.relativePath &&
    old.version.createdAt === item.version.createdAt))
  saveJournal(key, { ...journal, admissions })
}

// Serialize the read/merge/write, not just the write. Other design saves still
// go through the existing coordinator; mtime protects against another window.
const repairs = new Map<string, Promise<DesignArtifact | null>>()

// When a switch back has read old metadata but not yet installed documents,
// current() is still empty. Invalidate that in-flight hydration only.
const hydrating = new Set<{ root: string; dirty: Set<string> }>()
export async function trackDetachedAdmissions<T>(root: string, load: (dirty: Set<string>) => Promise<T>): Promise<T> {
  const entry = { root, dirty: new Set<string>() }
  hydrating.add(entry)
  try {
    return await load(entry.dirty)
  } finally {
    hydrating.delete(entry)
  }
}

export async function loadAdmittedArtifact(root: string, dir: string, id: string): Promise<DesignArtifact | null> {
  const key = journalKey(root, dir)
  const previous = repairs.get(key)
  const read = () => readAndRepair(root, dir, id, key)
  const task = previous ? previous.then(read, read) : read()
  repairs.set(key, task)
  try {
    return await task
  } finally {
    if (repairs.get(key) === task) repairs.delete(key)
  }
}

async function readAndRepair(root: string, dir: string, id: string, key: string): Promise<DesignArtifact | null> {
  const path = `${dir}/meta.json`
  const api = window.kunGui
  // After repeated conflicts, display the last disk state and retry the
  // receipt next time instead of making the entire drawing disappear.
  for (let attempt = 0; ; attempt++) {
    let pending = pendingDesignFileOperation(root, path)
    while (pending) {
      await pending
      pending = pendingDesignFileOperation(root, path)
    }
    if (removed(root, dir, id)) return null
    const read = await api.readWorkspaceFile({ workspaceRoot: root, path }).catch(() => null)
    const parsed = read?.ok && !read.truncated ? parseArtifactMeta(read.content, id, dir) : null
    const journal = readJournal(key, dir, id)
    if (!journal.admissions.length || attempt === 3) return parsed
    if (parsed && !journal.admissions.some(item => matchesArtifact(parsed, item))) {
      // A new drawing now owns the directory; never replay stale receipts.
      acknowledge(root, parsed, journal.admissions)
      return parsed
    }
    // Never overwrite a malformed or unreadable sidecar. A missing sidecar
    // requires a trusted baseline, an existing parent and exclusive creation.
    const missing = read && !read.ok && read.code === 'not_found'
    let artifact = parsed ?? (missing ? journal.fallback : null)
    if (!artifact || removed(root, dir, id)) return null
    if (!parsed) {
      const base = await api.readWorkspaceFile({ workspaceRoot: root, path: artifact.relativePath, maxBytes: 4096 }).catch(() => null)
      if (!base?.ok) return null
    }
    const gone: Admission[] = []
    for (const item of journal.admissions) {
      if (!matchesArtifact(artifact, item) || contains(artifact, item)) continue
      // The runtime may already have edited the private copy. Check only the
      // exact admitted path, never enumerate or infer versions from siblings.
      const file = await api.readWorkspaceFile({ workspaceRoot: root, path: item.version.relativePath, maxBytes: 4096 }).catch(() => null)
      if (file?.ok && file.content.length) artifact = mergeAdmission(artifact, item)
      // A deleted snapshot's number may later be reused by an unaccepted turn.
      if (file && !file.ok && file.code === 'not_found') gone.push(item)
    }
    if (removed(root, dir, id)) return null
    if (gone.length) acknowledge(root, parsed ?? journal.fallback!, gone)
    if (!parsed && artifact === journal.fallback) return null
    if (artifact === parsed) {
      if (!gone.length) acknowledge(root, artifact)
      return artifact
    }
    if (pendingDesignFileOperation(root, path)) continue
    const payload = { workspaceRoot: root, path, content: serializeArtifactMeta(artifact) }
    if (read?.ok) {
      const saved = await writeDesignWorkspaceFile({
        ...payload, expectedContent: read.content, expectedMtimeMs: read.mtimeMs
      }, api)
      if (!saved.ok && saved.code === 'modified_on_disk') continue
      if (saved.ok) acknowledge(root, artifact)
    } else if (typeof api.createWorkspaceFile === 'function') {
      const created = await api.createWorkspaceFile({ ...payload, requireExistingParent: true }).catch(() => null)
      if (created && !created.ok && created.code === 'already_exists') continue
      if (created?.ok) acknowledge(root, artifact)
    }
    // Keep the repaired projection and the receipt even if still read-only.
    return removed(root, dir, id) ? null : artifact
  }
}

export async function commitAdmittedTurn(
  options: Parameters<typeof reserveTurnVersion>[0],
  current: () => DesignArtifact | undefined,
  publish: (live: DesignArtifact, updated: DesignArtifact, activate: boolean) => void
): Promise<void> {
  const { before, after, context, get } = options
  const { workspaceRoot: root, documentId } = context
  const dir = artifactDirOf(after.relativePath)
  const id = before.id
  const live = current()
  if (!root || ![documentId, id].every(s => /^[\w.-]+$/.test(s) && s !== '.' && s !== '..') ||
      wasDesignDocumentRemoved(root, documentId) || removed(root, dir, id) ||
      (dir !== `.kun-design/${documentId}/${id}` && dir !== `.kun-design/${id}`)) return
  const item = admissionFor(before, after)
  if (!matchesArtifact(live ?? before, item) || !matchesArtifact(before, item)) return
  if (!live && get().workspaceRoot === root && get().documents.some(doc => doc.id === documentId)) return
  const key = journalKey(root, dir)
  const journal = readJournal(key, dir, id)
  const admissions = [...journal.admissions.filter(old =>
    matchesArtifact(before, old) && old.version.relativePath !== item.version.relativePath), item]
  const fallback = journal.fallback && matchesArtifact(journal.fallback, item) ? journal.fallback : before
  const durable = saveJournal(key, { admissions, fallback })

  if (!live) {
    // The original workspace is no longer mounted (or is still hydrating).
    // No index mutation, selection or error should leak into the new store.
    for (const load of hydrating) if (load.root === root) load.dirty.add(documentId)
    const repaired = await loadAdmittedArtifact(root, dir, id)
    // A switch back can finish hydration while the old-root write is in flight.
    const returned = current()
    if (returned && repaired && contains(repaired, item) && !removed(root, dir, id)) {
      const updated = mergeAdmission(returned, item)
      if (updated !== returned) publish(returned, updated, false)
    }
    return
  }
  const merged = mergeAdmission(live, item)
  if (merged === live) return
  const published = { ...merged, designMdPath: live.designMdPath ?? after.designMdPath }
  publish(live, published, options.activate)
  if (get().workspaceRoot === root) options.persistIndex()
  if (removed(root, dir, id)) return
  const path = artifactMetaPathOf(after.relativePath)
  const saved = await writeDesignWorkspaceFile({ workspaceRoot: root, path, content: serializeArtifactMeta(published) })
  if (saved.ok) {
    acknowledge(root, published)
    return
  }
  if (!durable && !removed(root, dir, id)) {
    await loadAdmittedArtifact(root, dir, id)
    if (!readJournal(key, dir, id).admissions.length) return
  }
  if (current()) throw new Error(`Could not persist ${before.kind.toUpperCase()} metadata: ${saved.message}`)
}
