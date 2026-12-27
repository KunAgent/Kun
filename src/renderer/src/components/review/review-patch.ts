import { presentableDiff } from '@codemirror/merge'
import { parsePatch } from 'diff'
import type { TaskWorkspaceDiffFileResponse } from '@shared/task-workspace'

export type ReviewRange = { from: number; to: number; className: string }
export type PatchLine = {
  oldNo: number | null
  newNo: number | null
  text: string
  tone: 'add' | 'del' | 'ctx'
  changes?: ReviewRange[]
}
export type PatchRow = { left?: PatchLine; right?: PatchLine }
export type PatchHunk = { header: string; lines: PatchLine[]; pairs: PatchRow[]; context: PatchLine[] }

/** Keep the Git line order for unified mode and anchors. Alignment never changes line numbers. */
function pairLines(lines: PatchLine[]): PatchRow[] {
  const pairs: PatchRow[] = []
  let i = 0
  while (i < lines.length) {
    if (lines[i].tone === 'ctx') {
      pairs.push({ left: lines[i], right: lines[i] })
      i++
      continue
    }
    const before: PatchLine[] = []
    const after: PatchLine[] = []
    while (i < lines.length && lines[i].tone !== 'ctx') {
      const line = lines[i++]
      if (line.tone === 'del') before.push(line)
      else after.push(line)
    }
    for (let j = 0; j < Math.max(before.length, after.length); j++) {
      const left = before[j]
      const right = after[j]
      if (left && right && left.text.length + right.text.length < 1600) {
        const changes = presentableDiff(left.text, right.text, { scanLimit: 80 })
        if (changes.length < 24) {
          left.changes = changes.map(({ fromA, toA }) => ({ from: fromA, to: toA, className: 'rv-word' }))
          right.changes = changes.map(({ fromB, toB }) => ({ from: fromB, to: toB, className: 'rv-word' }))
        }
      }
      pairs.push({ left, right })
    }
  }
  return pairs
}

function splitText(text?: string): string[] {
  if (!text) return []
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

export function reviewPatch(detail: TaskWorkspaceDiffFileResponse): PatchHunk[] {
  const patch = detail.patch ?? ''
  let file: ReturnType<typeof parsePatch>[number]
  try {
    file = parsePatch(patch)[0]
  } catch {
    // A truncated patch should not unmount the entire workspace review.
    return []
  }
  const headers = patch.match(/^@@ [^\r\n]+/gm) ?? []
  const oldText = splitText(detail.oldText)
  const newText = splitText(detail.newText)
  let oldEnd = 1
  let newEnd = 1
  const hunks: PatchHunk[] = []
  // Never infer hidden lines from a stale snapshot or from only one side.
  const contextTo = (oldStart: number, newStart: number): PatchLine[] => {
    if (oldStart - oldEnd !== newStart - newEnd || oldStart > oldText.length + 1 || newStart > newText.length + 1) return []
    const context: PatchLine[] = []
    for (let oldNo = oldEnd, newNo = newEnd; oldNo < oldStart; oldNo++, newNo++) {
      const text = oldText[oldNo - 1]
      if (text !== newText[newNo - 1]) return []
      context.push({ oldNo, newNo, text, tone: 'ctx' })
    }
    return context
  }
  for (const h of file?.hunks ?? []) {
    let oldNo = h.oldStart
    let newNo = h.newStart
    const lines: PatchLine[] = []
    for (const raw of h.lines) {
      const text = raw.slice(1)
      if (raw[0] === '+') lines.push({ oldNo: null, newNo: newNo++, text, tone: 'add' })
      else if (raw[0] === '-') lines.push({ oldNo: oldNo++, newNo: null, text, tone: 'del' })
      else if (raw[0] !== '\\') lines.push({ oldNo: oldNo++, newNo: newNo++, text, tone: 'ctx' })
    }
    hunks.push({
      header: headers[hunks.length] ?? `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`,
      lines, pairs: pairLines(lines), context: contextTo(h.oldStart, h.newStart)
    })
    oldEnd = oldNo
    newEnd = newNo
  }
  const trailing = contextTo(oldText.length + 1, newText.length + 1)
  if (trailing.length && hunks.length) hunks.push({ header: '', lines: [], pairs: [], context: trailing })
  return hunks
}
