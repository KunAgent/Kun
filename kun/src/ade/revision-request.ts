import type { ReviewComment, ReviewRevision } from '../contracts/review.js'

/** Keep original indentation and blank lines, including Markdown fences inside reviewed code. */
function codeBlock(lines: string[]): string {
  let width = 3
  for (const line of lines) {
    const run = /^\s*(`+)/.exec(line)?.[1]
    if (run) width = Math.max(width, run.length + 1)
  }
  const fence = '`'.repeat(width)
  return `${fence}\n${lines.join('\n')}\n${fence}`
}

function revisionLabel(revision: ReviewRevision | undefined): string {
  if (!revision) return '未知（未记录）'
  return [
    revision.completeness,
    revision.headRevision && `HEAD=${revision.headRevision}`,
    revision.contentHash && `contentHash=${revision.contentHash}`,
    revision.reason,
    revision.capturedAt
  ].filter(Boolean).join(' ')
}

/**
 * Deterministic revision-request rendering: the host, not the
 * model, assembles the batch text so the worker receives a stable,
 * numbered list regardless of which client pressed send.
 */
export function renderRevisionRequest(input: {
  workspaceId: string
  round: number
  comments: ReviewComment[]
  note?: string
  revision?: ReviewRevision
}): string {
  const comments = [...input.comments].sort(
    (a, b) =>
      a.path.localeCompare(b.path) ||
      a.side.localeCompare(b.side) ||
      a.line - b.line ||
      a.commentId.localeCompare(b.commentId)
  )
  const parts: string[] = [
    `<kun_review_request round="${input.round}" workspace="${input.workspaceId}">`,
    '请根据以下审查意见修改。每条意见都对应具体位置。'
  ]
  if (input.revision) parts.push(`发送时工作区版本：${revisionLabel(input.revision)}`)
  if (input.note?.trim()) parts.push(input.note.trim())
  parts.push('')
  comments.forEach((comment, index) => {
    const { rangeLines, lineText } = comment.anchor
    const range = rangeLines ? `${comment.line}-${comment.line + (rangeLines.length - 1)}` : `${comment.line}`
    const side = comment.side === 'old' ? '旧版本' : '新版本'
    parts.push(`${index + 1}. ${comment.path} 第 ${range} 行（${side}） side=${comment.side}`)
    if (comment.outdated) parts.push('   已过期（outdated）：代码已变化或位置不唯一，请先核对原文，不要直接按行号修改。')
    parts.push(`   批注时工作区版本：${revisionLabel(comment.revision)}`)
    const label = comment.outdated ? '原文' : '代码'
    parts.push(rangeLines ? `   ${label}：\n${codeBlock(rangeLines)}` : `   ${label}：${lineText}`)
    parts.push(`   意见：${comment.body}`, '')
  })
  parts.push('完成后，逐条说明处理结果：已修改 / 不同意（附原因）。', '</kun_review_request>')
  return parts.join('\n')
}
