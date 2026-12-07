import { lstat, mkdir, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'
import { isPathBelowDirectory } from '../adapters/file/path-containment.js'

export const RESEARCH_ARTIFACT_DIR = '.kun/research'

/**
 * Validates and normalizes a workspace-relative research report path.
 * Only `.md` files strictly under `.kun/research/` are allowed.
 */
export function normalizeResearchArtifactPath(raw: string): string | null {
  const normalized = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!normalized || normalized.includes('\0') || isAbsolute(normalized) || /^[a-zA-Z]:/.test(normalized)) {
    return null
  }
  const segments = normalized.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null
  if (!normalized.startsWith(`${RESEARCH_ARTIFACT_DIR}/`)) return null
  if (!normalized.toLowerCase().endsWith('.md')) return null
  return normalized
}

export function isValidResearchArtifactPath(raw: string): boolean {
  return normalizeResearchArtifactPath(raw) !== null
}

/** Deterministic default `.kun/research/<slug>.md` path for a research task. */
export function defaultResearchArtifactPath(label: string, taskSeq?: number): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'report'
  const prefix = taskSeq !== undefined ? `${taskSeq}-` : ''
  return `${RESEARCH_ARTIFACT_DIR}/${prefix}${slug}.md`
}

export function isResearchArtifactRelativeFile(relativePath: string): boolean {
  const normalized = relativePath.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  return normalized === RESEARCH_ARTIFACT_DIR || normalized.startsWith(`${RESEARCH_ARTIFACT_DIR}/`)
}

export type ResearchArtifactSyncResult = {
  artifactPath: string
  synced: boolean
  source: 'worktree_file' | 'fallback_summary' | 'none'
  unexpectedSourceFiles: string[]
  error?: string
}

/**
 * Verifies that a research worker did not edit source files outside
 * `.kun/research/`, then atomically copies its markdown report from the
 * isolated worktree back to `<sourceRoot>/.kun/research/...`. If the worker
 * returned a structured summary via `submit_result` without writing the file,
 * materializes the markdown report as a safe fallback.
 */
export async function syncResearchArtifact(input: {
  worktreePath?: string
  sourceRoot?: string
  artifactPath?: string
  changedFiles?: readonly string[]
  title: string
  summary?: string
}): Promise<ResearchArtifactSyncResult> {
  const artifactPath = (input.artifactPath ? normalizeResearchArtifactPath(input.artifactPath) : null)
    ?? defaultResearchArtifactPath(input.title)
  const unexpectedSourceFiles = (input.changedFiles ?? [])
    .filter((file) => !isResearchArtifactRelativeFile(file))

  if (!input.sourceRoot) {
    return { artifactPath, synced: false, source: 'none', unexpectedSourceFiles }
  }

  const destRoot = resolve(input.sourceRoot, RESEARCH_ARTIFACT_DIR)
  const destPath = resolve(input.sourceRoot, artifactPath)
  if (!isPathBelowDirectory(destRoot, destPath)) {
    return {
      artifactPath,
      synced: false,
      source: 'none',
      unexpectedSourceFiles,
      error: 'Destination research artifact path escapes .kun/research/'
    }
  }

  let content: string | null = null
  let source: ResearchArtifactSyncResult['source'] = 'none'

  if (input.worktreePath && resolve(input.worktreePath) !== resolve(input.sourceRoot)) {
    const srcRoot = resolve(input.worktreePath, RESEARCH_ARTIFACT_DIR)
    const srcPath = resolve(input.worktreePath, artifactPath)
    if (isPathBelowDirectory(srcRoot, srcPath)) {
      const statResult = await lstat(srcPath).catch(() => null)
      if (statResult?.isSymbolicLink()) {
        return {
          artifactPath,
          synced: false,
          source: 'none',
          unexpectedSourceFiles,
          error: 'Research artifact cannot be a symbolic link'
        }
      }
      if (statResult?.isFile()) {
        content = await readFile(srcPath, 'utf8')
        source = 'worktree_file'
      }
    }
  } else {
    const existing = await lstat(destPath).catch(() => null)
    if (existing?.isFile() && !existing.isSymbolicLink()) {
      return { artifactPath, synced: true, source: 'worktree_file', unexpectedSourceFiles }
    }
  }

  if (content === null && input.summary?.trim()) {
    content = `# ${input.title.trim()}\n\n${input.summary.trim()}\n`
    source = 'fallback_summary'
  }

  if (content === null) {
    return { artifactPath, synced: false, source: 'none', unexpectedSourceFiles }
  }

  await mkdir(dirname(destPath), { recursive: true })
  const destStat = await lstat(destPath).catch(() => null)
  if (destStat?.isSymbolicLink()) {
    return {
      artifactPath,
      synced: false,
      source: 'none',
      unexpectedSourceFiles,
      error: 'Destination research artifact path is a symbolic link'
    }
  }
  await atomicWriteFile(destPath, content, { durable: true, allowDirectWriteFallback: false })
  return { artifactPath, synced: true, source, unexpectedSourceFiles }
}
