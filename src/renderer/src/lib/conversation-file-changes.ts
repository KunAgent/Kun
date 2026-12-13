import { createTwoFilesPatch } from 'diff'
import { dedupeAcpMediatedChanges } from '../agent/acp-mediated-changes'
import { readToolPresentation } from '../agent/tool-presentation'
import type { ChatBlock, ToolBlock } from '../agent/types'
import { extractDiffFilePath, extractUnifiedDiffText, formatFilePathForDisplay } from './diff-stats'
import { readToolFileState } from './turn-file-undo-inputs'

function outputRecord(detail: string | undefined): Record<string, unknown> {
  if (!detail?.trimStart().startsWith('{')) return {}
  try { return JSON.parse(detail) } catch { return {} }
}

function patchPath(section: string): string | undefined {
  const header = section.split('\n@@', 1)[0]
  for (const marker of ['+++ ', '--- ']) {
    const line = header.split('\n').find(line => line.startsWith(marker))
    const path = line?.slice(4).split('\t')[0].trim()
    if (path && path !== '/dev/null') return path.replace(/^[ab]\//, '')
  }
  return /^diff --git a\/.+ b\/(.+)$/m.exec(header)?.[1] ?? extractDiffFilePath(section)
}

function fileSections(patch: string): string[] {
  const git = patch.split(/(?=^diff --git )/m)
  if (git.length > 1 || patch.startsWith('diff --git ')) return git.filter(section => section.startsWith('diff --git '))
  return patch.split(/\n(?=--- [^\n]+\n\+\+\+ )/)
}

/** A path is evidence of a change even when the tool has no textual diff.
 * These rows are display-only: never feed the synthetic rows back into undo. */
export function conversationFileChanges(blocks: ChatBlock[], workspaceRoot = ''): ToolBlock[] {
  const rows = new Map<string, ToolBlock>()
  const normalized = (path: string | undefined) => formatFilePathForDisplay(path, workspaceRoot)?.replace(/^\.\//, '')
  const add = (source: ToolBlock, path: string | undefined, patch?: string) => {
    const filePath = normalized(path)
    if (!filePath) return
    const previous = rows.get(filePath)
    const detail = patch && !/^(Binary files .* differ|GIT binary patch)$/m.test(patch) ? patch.trim() : undefined
    if (previous) {
      if (detail) previous.detail = previous.detail ? `${previous.detail}\n\n${detail}` : detail
      return
    }
    rows.set(filePath, { ...source, filePath, detail })
  }

  for (const block of dedupeAcpMediatedChanges(blocks)) {
    if (block.kind !== 'tool' || block.status !== 'success') continue
    if (block.toolKind === 'command_execution') {
      if (Array.isArray(block.meta?.shellChangedPaths)) {
        for (const path of block.meta.shellChangedPaths) {
          if (typeof path === 'string') add({ ...block, id: `shell:${JSON.stringify([block.id, path])}` }, path)
        }
      }
      continue
    }
    const presentation = readToolPresentation(block)
    if (block.toolKind !== 'file_change' && !['edit', 'write', 'delete', 'move', 'fs.write'].includes(presentation.kind)) continue
    if (presentation.kind === 'read' || block.meta?.toolName === 'read_file') continue
    const output = outputRecord(block.detail)
    if (output.changed === false || output.noop === true || output.error) continue
    const path = readToolFileState(block.meta)?.path ?? block.filePath ?? presentation.filePath
    let index = 0
    const file = (name: string | undefined, patch?: string) => {
      const source = index++ ? { ...block, id: `${block.id}:file:${index}` } : block
      add(source, name, patch)
    }
    // Codex's outer unifiedDiff can be cumulative. Prefer each operation's
    // own changes, or edits from earlier calls would be counted repeatedly.
    if (Array.isArray(output.changes)) {
      for (const entry of output.changes) {
        if (!entry || typeof entry.path !== 'string' || entry.changed === false) continue
        const patch = entry.patch ?? entry.diff
        file(entry.path, typeof patch === 'string' ? extractUnifiedDiffText(patch) : undefined)
      }
      if (index) continue
    }
    if (presentation.diffs?.length) {
      for (const diff of presentation.diffs) {
        if (diff.oldText === diff.newText) continue
        file(diff.path, createTwoFilesPatch(diff.path, diff.path, diff.oldText ?? '', diff.newText, '', '', {
          context: 3, timeout: 50, maxEditLength: 4_000
        }))
      }
      continue
    }
    const patch = extractUnifiedDiffText(block.detail) ?? extractUnifiedDiffText(presentation.patch)
    if (patch) {
      const sections = fileSections(patch)
      for (const section of sections) file(sections.length === 1 && path ? path : patchPath(section), section)
    } else {
      file(path ?? (typeof output.path === 'string' ? output.path : undefined))
    }
    if (Array.isArray(output.diffPaths)) {
      for (const name of output.diffPaths) if (typeof name === 'string') file(name)
    }
  }

  // A long turn's early tools may not be on this page. Keep real rows and
  // their patches first; supplement them from the pinned opening message.
  for (const block of blocks) {
    if (block.kind !== 'user' || !block.meta?.turnChangedPaths) continue
    for (const path of block.meta.turnChangedPaths) {
      add({ kind: 'tool', id: `change:${JSON.stringify([block.id, path])}`, turnId: block.turnId,
        summary: path, status: 'success', toolKind: 'file_change' }, path)
    }
  }
  return [...rows.values()]
}
