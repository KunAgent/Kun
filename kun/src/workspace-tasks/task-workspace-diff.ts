import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import { splitPatchByFile, type PatchFileSection } from './patch-split.js'
import { workspaceGit } from './workspace-git.js'
import type { ReviewRevision } from '../contracts/review-revision.js'

/**
 * Review diff assembly: the captured patch artifact is
 * split per file for the list view; per-file requests add old/new full
 * texts — old from `git show <base>:<path>`, new from the worktree —
 * while binary or > 1 MiB files degrade to stats only.
 */
export const DIFF_TEXT_LIMIT_BYTES = 1024 * 1024

export type TaskWorkspaceDiffFile = {
  path: string
  oldPath?: string
  status: PatchFileSection['status']
  /** Identity of the reviewed patch, independent of other files in the capture. */
  patchDigest: string
  insertions: number
  deletions: number
  binary: boolean
  tooLarge: boolean
}

export type TaskWorkspaceDiffList = {
  files: TaskWorkspaceDiffFile[]
  headRevision?: string
  revision?: ReviewRevision
}

export type TaskWorkspaceDiffFileDetail = TaskWorkspaceDiffFile & {
  patch?: string
  oldText?: string
  newText?: string
}

type PatchReader = { get(id: string): Promise<string | null> }

const bytes = (text: string | undefined): number =>
  text === undefined ? 0 : Buffer.byteLength(text)

export function isHistoricalTaskWorkspaceDiff(record: TaskWorkspaceRecord): boolean {
  return record.reclamation?.status === 'reclaiming' || record.reclamation?.status === 'reclaimed' ||
    ['integrated', 'removed', 'preserved'].includes(record.state)
}

async function patchFor(record: TaskWorkspaceRecord, artifacts: PatchReader): Promise<string> {
  const delivery = record.delivery
  const historical = isHistoricalTaskWorkspaceDiff(record)
  if (historical && delivery?.mode === 'merge-branch' && record.repositoryRoot) {
    return workspaceGit(record.repositoryRoot, [
      'diff', '--binary', '--no-ext-diff', '--no-textconv', delivery.baseRevision, delivery.headRevision, '--'
    ]).catch((error: unknown) => {
      if (!delivery.patchArtifactId) throw error
      return artifacts.get(delivery.patchArtifactId).then((patch) => {
        if (patch === null) throw error
        return patch
      })
    })
  }
  const artifactId = historical && delivery ? delivery.patchArtifactId : record.patchArtifactId
  if (!artifactId) {
    if (historical && delivery?.mode === 'apply-patch' &&
      delivery.patchDigest === createHash('sha256').update('').digest('hex')) return ''
    if (historical) throw new Error('no retained patch or delivery commit for this workspace')
    return ''
  }
  const patch = await artifacts.get(artifactId)
  if (historical && (patch === null || (delivery?.mode === 'apply-patch' &&
    createHash('sha256').update(patch).digest('hex') !== delivery.patchDigest))) {
    throw new Error('retained workspace patch is unavailable')
  }
  return patch ?? ''
}

export async function taskWorkspaceDiffList(
  record: TaskWorkspaceRecord,
  artifacts: PatchReader,
  revision?: ReviewRevision
): Promise<TaskWorkspaceDiffList> {
  const sections = splitPatchByFile(await patchFor(record, artifacts))
  return {
    files: sections.map(({ patch, ...section }) => ({
      ...section,
      patchDigest: createHash('sha256').update(patch).digest('hex'),
      tooLarge: bytes(patch) > DIFF_TEXT_LIMIT_BYTES
    })),
    ...(record.headRevision ? { headRevision: record.headRevision } : {}),
    ...(revision ? { revision } : {})
  }
}

async function readCapped(path: string): Promise<{ text?: string; tooLarge: boolean }> {
  const info = await stat(path).catch(() => undefined)
  if (!info?.isFile()) return { tooLarge: false }
  if (info.size > DIFF_TEXT_LIMIT_BYTES) return { tooLarge: true }
  return { text: await readFile(path, 'utf8').catch(() => undefined), tooLarge: false }
}

export async function taskWorkspaceDiffFile(
  record: TaskWorkspaceRecord,
  artifacts: PatchReader,
  path: string
): Promise<TaskWorkspaceDiffFileDetail | undefined> {
  const section = splitPatchByFile(await patchFor(record, artifacts))
    .find((s) => s.path === path || s.oldPath === path)
  if (!section) return undefined
  const stats: TaskWorkspaceDiffFile = {
    path: section.path,
    ...(section.oldPath ? { oldPath: section.oldPath } : {}),
    status: section.status,
    patchDigest: createHash('sha256').update(section.patch).digest('hex'),
    insertions: section.insertions,
    deletions: section.deletions,
    binary: section.binary,
    tooLarge: false
  }
  const historical = isHistoricalTaskWorkspaceDiff(record)
  const gitRoot = historical ? record.repositoryRoot : record.path
  const base = historical ? record.delivery?.baseRevision ?? record.baseRevision : record.baseRevision
  const oldText = section.binary || section.status === 'added' || !base || !gitRoot
    ? undefined
    : await workspaceGit(gitRoot, ['show', `${base}:${section.oldPath ?? section.path}`])
        .catch(() => undefined)
  const newRead = await (async (): Promise<{ text?: string; tooLarge: boolean }> => {
    if (section.binary || section.status === 'deleted') return { tooLarge: false }
    if (!historical) return readCapped(resolve(record.path, section.path))
    if (record.delivery?.mode === 'merge-branch' && gitRoot) {
      const text = await workspaceGit(gitRoot, ['show', `${record.delivery.headRevision}:${section.path}`])
        .catch(() => undefined)
      return bytes(text) > DIFF_TEXT_LIMIT_BYTES ? { tooLarge: true } : { text, tooLarge: false }
    }
    // Read the content-addressed postimage recorded in the verified patch, not live HEAD.
    if (gitRoot && record.delivery?.mode === 'apply-patch') {
      const prefix = /^index [a-f0-9]+\.\.([a-f0-9]{4,64})(?: [0-7]+)?$/m.exec(section.patch)?.[1]
      const oid = prefix && (await workspaceGit(gitRoot, ['rev-parse', `--disambiguate=${prefix}`]).catch(() => '')).trim()
      if (oid && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) {
        const size = await workspaceGit(gitRoot, ['cat-file', '-s', oid]).catch(() => '')
        if (/^\d+$/.test(size.trim()) && Number(size.trim()) > DIFF_TEXT_LIMIT_BYTES) return { tooLarge: true }
        const text = await workspaceGit(gitRoot, ['cat-file', 'blob', oid]).catch(() => undefined)
        return { text, tooLarge: bytes(text) > DIFF_TEXT_LIMIT_BYTES }
      }
    }
    return { tooLarge: false }
  })()
  const newText = newRead.text
  const tooLarge =
    bytes(section.patch) > DIFF_TEXT_LIMIT_BYTES ||
    bytes(oldText) > DIFF_TEXT_LIMIT_BYTES ||
    newRead.tooLarge
  if (tooLarge) return { ...stats, tooLarge: true }
  return {
    ...stats,
    patch: section.patch,
    ...(oldText !== undefined ? { oldText } : {}),
    ...(newText !== undefined ? { newText } : {})
  }
}
