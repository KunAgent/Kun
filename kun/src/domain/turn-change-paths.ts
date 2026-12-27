import type { TurnItem } from '../contracts/items.js'
import { toolPresentationKind } from '../contracts/tool-presentation-fields.js'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

/** Keep display evidence on the user item pinned by the paginated timeline.
 * Only terminal results count, never arguments, stdout or proposed edits. */
export function collectTurnPaths(items: readonly TurnItem[], turnId: string) {
  const paths = new Set<string>()
  const add = (path: unknown) => {
    if (typeof path === 'string' && path.trim()) paths.add(path)
  }
  for (const item of items) {
    if (item.turnId !== turnId || item.kind !== 'tool_result') continue
    if (item.status !== 'completed' && item.status !== 'failed') continue
    if (item.toolName === 'bash' && Array.isArray(item.meta?.shellChangedPaths)) {
      item.meta.shellChangedPaths.forEach(add)
    }
    if (item.status !== 'completed' || item.isError || item.toolKind === 'command_execution') continue
    const view = record(item.meta?.toolPresentation ?? item.meta?.delegatedTool)
    const kind = view.kind ?? toolPresentationKind(item.toolName, item.toolKind)
    if (kind === 'read' || !(item.toolKind === 'file_change' || ['edit', 'write', 'delete', 'move', 'fs.write'].includes(String(kind)))) continue
    const output = record(item.output)
    if (output.changed === false || output.error || output.noop === true) continue
    const edits = output.changes ?? output.diffs ?? view.diffs
    if (Array.isArray(edits) && edits.length) {
      for (const entry of edits) {
        const edit = record(entry)
        if (edit.changed !== false && !(typeof edit.newText === 'string' && edit.newText === edit.oldText)) add(edit.path ?? edit.relative_path)
      }
      continue
    }
    if (Array.isArray(output.diffPaths)) output.diffPaths.forEach(add)
    add(record(item.meta?.fileState).path ?? output.path ?? output.relative_path ?? view.filePath)
  }
  return paths
}
