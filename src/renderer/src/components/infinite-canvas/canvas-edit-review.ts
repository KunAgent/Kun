import type { ChatBlock } from '../../agent/types'
import { approvalToolPresentation } from '../chat/approval-tool-presentation'
import { rootKey } from './canvas-model'
import { safeFile } from './canvas-storage'

export type ApprovalBlock = Extract<ChatBlock, { kind: 'approval' }>

// Only offer a one-time decision when the runtime supplied the entire edit.
// A summary, tool output, message or attachment is never an approval source.
export function canvasEditReview(block: ApprovalBlock, root: string) {
  const action = block.action
  const args = action?.arguments
  if (block.status !== 'pending' || !block.turnId || !block.approvalId || block.toolName !== 'edit' ||
    action?.kind !== 'file' || action.toolName !== 'edit' || !args || !action.workspace ||
    rootKey(action.workspace) !== rootKey(root) || (action.cwd && rootKey(action.cwd) !== rootKey(root)) ||
    action.permissionOptions?.length || !action.targets?.length) return
  const path = args.path
  if (typeof path !== 'string' || !safeFile(path) || path !== path.trim() || /[:\\]|[\u202a-\u202e\u2066-\u2069]/u.test(path) ||
    /[\r\n\t]/u.test(path) ||
    action.targets.some(t => t.kind !== 'file' || (t.value !== path && t.value !== `${rootKey(root)}/${path}`))) return
  const multiple = Array.isArray(args.edits)
  const allowed = multiple ? ['path', 'edits'] : ['path', 'oldText', 'newText']
  if (Object.keys(args).some(key => !allowed.includes(key)) || /\[redacted\]|[\u202a-\u202e\u2066-\u2069]/iu.test(JSON.stringify(args))) return
  const edits = Array.isArray(args.edits) ? args.edits : [args]
  if (!edits.length || !edits.every(edit => edit && typeof edit.oldText === 'string' && edit.oldText &&
    typeof edit.newText === 'string' && (!multiple || Object.keys(edit).every(key => key === 'oldText' || key === 'newText')))) return
  const diffs = approvalToolPresentation(action)?.diffs
  if (!diffs || diffs.length !== edits.length) return
  return { path, diffs }
}
