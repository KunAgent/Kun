import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import type { ReviewComment } from '../contracts/review.js'
import { workspaceGit } from '../workspace-tasks/workspace-git.js'
import { DIFF_TEXT_LIMIT_BYTES, isHistoricalTaskWorkspaceDiff, taskWorkspaceDiffFile } from '../workspace-tasks/task-workspace-diff.js'
import { splitPatchByFile } from '../workspace-tasks/patch-split.js'
import { reanchorComment } from './review-anchor.js'
import type { FileReviewStore } from './review-store.js'

type Location = Pick<ReviewComment, 'path' | 'side'>
type PatchReader = { get(id: string): Promise<string | null> }

/** Read only the requested side. Never treat the newline at EOF as another line. */
export function reviewLineReader(record: TaskWorkspaceRecord, artifacts?: PatchReader) {
  let renames: Promise<Map<string, string>> | undefined
  async function readSide({ side, path }: Location): Promise<string | undefined> {
    if (/^[a-z]:|[\\\0\r\n]/i.test(path) || path.split('/').some((part) =>
      !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) return undefined
    if (isHistoricalTaskWorkspaceDiff(record)) {
      if (!artifacts) return undefined
      const detail = await taskWorkspaceDiffFile(record, artifacts, path)
      return side === 'old' ? detail?.oldText : detail?.newText
    }
    if (side === 'old') {
      if (!record.baseRevision) return undefined
      if (record.patchArtifactId && artifacts) {
        renames ??= artifacts.get(record.patchArtifactId).then((patch) => new Map(
          splitPatchByFile(patch ?? '').map((section) => [section.path, section.oldPath ?? section.path])
        ))
        path = (await renames).get(path) ?? path
      }
      const blob = `${record.baseRevision}:${path}`
      const size = Number(await workspaceGit(record.path, ['cat-file', '-s', blob]))
      if (size > DIFF_TEXT_LIMIT_BYTES) return undefined
      return workspaceGit(record.path, ['cat-file', 'blob', blob])
    }
    const root = await realpath(record.path)
    const file = resolve(root, path)
    if (await realpath(file) !== file) return undefined
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size > DIFF_TEXT_LIMIT_BYTES) return undefined
      const bytes = Buffer.alloc(info.size + 1)
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
      if (bytesRead !== info.size || (await handle.stat()).mtimeMs !== info.mtimeMs) return undefined
      return bytes.toString('utf8', 0, bytesRead)
    } finally {
      await handle.close()
    }
  }
  return async (location: Location): Promise<string[] | null> => {
    const text = await readSide(location).catch(() => undefined)
    if (!text || text.includes('\0') || Buffer.byteLength(text) > DIFF_TEXT_LIMIT_BYTES) return null
    const lines = text.split(/\r?\n/)
    if (lines.at(-1) === '') lines.pop()
    return lines
  }
}

/** Read each side once, without retaining every file or launching unbounded Git processes. */
export async function locateReviewComments(comments: ReviewComment[], readLines: ReturnType<typeof reviewLineReader>) {
  const groups = new Map<string, ReviewComment[]>()
  for (const comment of comments) {
    const key = `${comment.side}:${comment.path}`
    const group = groups.get(key) ?? []
    group.push(comment)
    groups.set(key, group)
  }
  const updates: { commentId: string; line?: number; outdated: boolean }[] = []
  for (const group of groups.values()) {
    const lines = await readLines(group[0])
    for (const comment of group) {
      const result = lines && reanchorComment(comment, lines)
      updates.push(result && 'line' in result
        ? { commentId: comment.commentId, line: result.line, outdated: false }
        : { commentId: comment.commentId, outdated: true })
    }
  }
  return updates
}

/** Post-capture re-anchor, called from TaskWorkspaceService.onChange. */
export async function reanchorWorkspaceComments(
  store: FileReviewStore,
  record: TaskWorkspaceRecord
): Promise<void> {
  const file = await store.list(record.workspaceId)
  const open = file.comments.filter((c) => c.state !== 'resolved')
  const updates = await locateReviewComments(open, store.reviewLines(record))
  await store.reanchorResult(record.workspaceId, updates)
}
