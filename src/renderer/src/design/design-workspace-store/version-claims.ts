import { normalizeDesignPersistenceWorkspaceRoot, pendingDesignFileOperation, writeDesignWorkspaceFile } from '../design-persistence-coordinator'
import { designPreviewRenderState } from '../design-preview-file'
import type { DesignArtifactVersion } from '../design-types'
import { svgArtifactStatusForSource } from '../svg/svg-artifact-status'
import { isSvgArtifactSkeleton } from '../svg/svg-skeleton'

// Metadata changes only on admission. Hold a synchronous lease as well so two
// submissions in the same renderer cannot both decide to reuse an empty V1.
const claims = new Set<string>()
const key = (root: string, path: string) => JSON.stringify([normalizeDesignPersistenceWorkspaceRoot(root), path])

export function initialVersionBusy(root: string, version: DesignArtifactVersion): boolean {
  return Boolean(version.initialClaimed || claims.has(key(root, version.relativePath)))
}

export function claimInitial(root: string, path: string): () => void {
  const id = key(root, path)
  if (claims.has(id)) throw new Error(`Design version already reserved: ${path}`)
  claims.add(id)
  return () => { claims.delete(id) }
}

export function versionFileGuard(options: {
  workspaceRoot: string
  path: string
  content: string
  basePath?: string
  waitingForInitial?: boolean
}) {
  const { workspaceRoot, path, basePath } = options
  let expected = options.content
  let waiting = options.waitingForInitial
  let modified: number | undefined
  const changed = (file: string) => new Error(`The design file changed or is incomplete: ${file}. Please retry.`)
  async function read(file: string) {
    await pendingDesignFileOperation(workspaceRoot, file)
    const result = await window.kunGui.readWorkspaceFile({ workspaceRoot, path: file })
    if (!result.ok || result.truncated || !result.content.trim() || pendingDesignFileOperation(workspaceRoot, file)) {
      throw changed(file)
    }
    return result
  }
  return {
    content: () => expected,
    mtime: () => modified,
    async validate(atDispatch: boolean, active: () => boolean) {
      const [copy, source] = await Promise.all([read(path), basePath ? read(basePath) : undefined])
      if (!active() || copy.content !== expected || (modified != null && modified !== copy.mtimeMs)) throw changed(path)
      modified = copy.mtimeMs
      if (!source || !basePath) return
      if (!waiting) {
        if (source.content !== expected) throw changed(basePath)
        return
      }
      // A prior turn owns this placeholder. Only its *completed* output can
      // replace the seed in our private file. Never refresh a normal branch.
      if (!atDispatch) return
      const complete = basePath.endsWith('.html')
        ? designPreviewRenderState(source.content) === 'renderable'
        : !isSvgArtifactSkeleton(source.content) && svgArtifactStatusForSource(source.content) === 'ready'
      if (!complete || !active()) throw changed(basePath)
      const written = await writeDesignWorkspaceFile({ workspaceRoot, path, content: source.content,
        expectedContent: copy.content, expectedMtimeMs: copy.mtimeMs })
      if (!written.ok) throw changed(path)
      expected = source.content
      modified = written.mtimeMs
      waiting = false
      const [updated, latest] = await Promise.all([read(path), read(basePath)])
      if (!active() || updated.content !== expected || (modified != null && modified !== updated.mtimeMs)) throw changed(path)
      if (latest.content !== expected) throw changed(basePath)
      modified = updated.mtimeMs
    }
  }
}
