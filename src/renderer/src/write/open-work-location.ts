import { requestKnowledgeSourceNavigation } from '../lib/knowledge-source-navigation'
import { useWriteWorkspaceStore } from './write-workspace-store'
import { headingLine, workHeadingSlug } from './work-headings'
import { normalizeWritePath } from './write-path-normalization'

let generation = 0
export async function openWorkLocation(root: string, path: string, heading?: string, page?: number, line?: number, excerpt?: string, lineEnd?: number): Promise<void> {
  const ticket = ++generation
  const store = useWriteWorkspaceStore.getState()
  if (store.workspaceRoot !== root) return
  if (normalizeWritePath(store.activeFilePath ?? '') !== normalizeWritePath(path)) await store.openFile(root, path)
  const active = useWriteWorkspaceStore.getState()
  if (generation !== ticket || active.workspaceRoot !== root || !active.activeFilePath ||
    normalizeWritePath(active.activeFilePath) !== normalizeWritePath(path)) return
  if (page && active.activeFileKind === 'pdf') {
    requestKnowledgeSourceNavigation({ filePath: path, location: { kind: 'pdf', pageStart: page, pageEnd: page } })
  } else if (active.activeFileKind === 'text') {
    const start = heading ? headingLine(active.fileContent, workHeadingSlug(heading)) : line
    if (!start || start < 1) return
    const end = lineEnd ?? start
    if (end < start || end > active.fileContent.split(/\r\n?|\n/).length) return
    requestKnowledgeSourceNavigation({
      filePath: path, location: { kind: 'text', lineStart: start, lineEnd: end, ...(excerpt && { excerpt }) }
    })
  }
}
