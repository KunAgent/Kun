import { z } from 'zod'
import type { ToolBlock } from '../../agent/types'
import { browserStorage } from '../../lib/browser-storage'
import { workspaceRootScopeKey } from '../../lib/workspace-path'

export type ConversationReviewScope = {
  threadId: string
  workspaceRoot: string
  view: 'conversation' | 'last-turn'
}

// Structural until DiffView exposes its optional review contract.
const selection = z.object({
  side: z.enum(['old', 'new']), line: z.int().positive(),
  lines: z.array(z.string()).min(1), hunk: z.int().nonnegative()
})
export type DiffSelection = z.infer<typeof selection>
const comment = z.object({
  id: z.string().min(1), path: z.string().min(1), version: z.string().min(1),
  selection, text: z.string().min(1), resolved: z.boolean()
})
const comments = z.array(comment)
export type ConversationComment = z.infer<typeof comment>
export type Anchor = Pick<ConversationComment, 'path' | 'version' | 'selection'>

export function conversationReviewKey(scope: ConversationReviewScope): string {
  return 'kun:conversation-review:v1:' + JSON.stringify([
    workspaceRootScopeKey(scope.workspaceRoot), scope.threadId, scope.view
  ])
}

// Keep only the selected code, not a copy of the entire patch for every note.
// Fingerprint the exact diff (including whitespace and other hunks). A new turn
// can repeat an identical patch; it must not inherit the previous turn's anchors.
export function patchVersion(file: ToolBlock, view: ConversationReviewScope['view']): string {
  const patch = file.detail ?? ''
  let a = 0x811c9dc5
  let b = 5381
  for (let i = 0; i < patch.length; i++) {
    const code = patch.charCodeAt(i)
    a = Math.imul(a ^ code, 16777619)
    b = Math.imul(b, 33) ^ code
  }
  const turn = view === 'last-turn' ? file.turnId || file.id : ''
  return `${turn}:${patch.length}:${(a >>> 0).toString(16)}:${(b >>> 0).toString(16)}`
}

export function readReview(key: string): { items: ConversationComment[]; raw: string | null; error?: boolean } {
  try {
    const raw = browserStorage()?.getItem(key) ?? null
    return { raw, items: raw === null ? [] : comments.parse(JSON.parse(raw)) }
  } catch {
    return { raw: null, items: [], error: true }
  }
}

// Refuse to overwrite unreadable data or a newer edit from another window.
export function saveReview(key: string, previous: string | null, items: ConversationComment[]): string | null {
  try {
    const storage = browserStorage()
    if (!storage || storage.getItem(key) !== previous) return null
    const raw = JSON.stringify(items)
    storage.setItem(key, raw)
    return raw
  } catch {
    return null
  }
}
