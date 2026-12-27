import { useMemo } from 'react'
import { requestKnowledgeSourceNavigation } from '../../lib/knowledge-source-navigation'
import { useChatStore } from '../../store/chat-store'
import { useWorkViewStore } from '../../write/work-view-store'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { isWriteFileTab } from '../../write/write-editor-layout'
import { normalizeWritePath } from '../../write/write-path-normalization'
import { writeDocumentContextMatches } from '../../write/write-document-context'
import { quoteRelativePath } from '../../write/work-quote-locator'
import { useAnswerEditor, type AnswerEditor } from '../../write/work-answer-editor'
import type { WorkAnswerActions } from './work-answer-scope'
import type { WorkCitation } from './work-answer-sources'

function ownsConversation(root: string, thread: string | null): boolean {
  const chat = useChatStore.getState()
  return chat.route === 'write' && chat.activeThreadId === thread && useWriteWorkspaceStore.getState().workspaceRoot === root
}

export async function openWorkCitation(root: string, thread: string | null, citation: WorkCitation): Promise<boolean> {
  const { path, location } = citation
  if (!path || !quoteRelativePath(root, path) || !ownsConversation(root, thread)) return false
  const state = useWriteWorkspaceStore.getState()
  if (state.reviewActive || state.pendingAgentReview) return false
  const { groups, focusedGroupId } = state.editorLayout
  const matches = groups.filter((group) => group.tabs.some((tab) => isWriteFileTab(tab) && !tab.pdfView &&
    normalizeWritePath(tab.path) === normalizeWritePath(path)))
  const existing = matches.find((group) => group.id === focusedGroupId) ?? matches[0]
  const groupId = existing?.id ?? focusedGroupId
  // Never close a draft, re-load an open document, or switch the session.
  if (existing) state.activateTab(groupId, path)
  else await state.openFile(root, path, { groupId, viewMode: /\.pdf$/i.test(path) ? 'rich' : 'read' })
  const next = useWriteWorkspaceStore.getState()
  if (!ownsConversation(root, thread) || !next.activeFilePath || next.fileError || next.fileLoading ||
    next.editorLayout.focusedGroupId !== groupId || normalizeWritePath(next.activeFilePath) !== normalizeWritePath(path) ||
    next.reviewActive || next.pendingAgentReview) return false
  if (next.activeFileKind === 'text' && next.previewMode !== 'read') next.setTabViewMode(groupId, next.activeFilePath, 'read')
  const view = useWorkViewStore.getState()
  if (!view.split) view.toggleSplit()
  view.showDocument()
  if (location) requestKnowledgeSourceNavigation({ filePath: next.activeFilePath, location })
  return true
}

function canAppend(editor: AnswerEditor, thread: string | null): boolean {
  const state = useWriteWorkspaceStore.getState()
  return editor === useAnswerEditor.getState() && editor.editable && ownsConversation(editor.workspaceRoot, thread) &&
    writeDocumentContextMatches(state, editor) && state.activeFileKind === 'text' && state.previewMode !== 'read' &&
    !state.fileLoading && !state.fileError && !state.fileTruncated && !state.reviewActive && !state.pendingAgentReview
}

export function useWorkAnswerActions(root: string, thread: string | null): WorkAnswerActions {
  const editor = useAnswerEditor()
  const blocked = useWriteWorkspaceStore((s) => s.previewMode === 'read' || s.fileLoading || !!s.fileError ||
    s.fileTruncated || s.reviewActive || !!s.pendingAgentReview || s.activeFileKind !== 'text')
  return useMemo(() => {
    const relative = editor && editor.workspaceRoot === root && /\.(md|markdown|mdx)$/i.test(editor.filePath)
      ? quoteRelativePath(root, editor.filePath) : null
    return {
      root,
      open: (citation) => openWorkCitation(root, thread, citation),
      target: !blocked && relative && editor?.editable ? {
        relative,
        append(markdown) {
          if (!canAppend(editor, thread)) return null
          const undo = editor.append(markdown, useWriteWorkspaceStore.getState().fileContent)
          return undo ? () => canAppend(editor, thread) && undo() : null
        }
      } : null
    }
  }, [editor, root, blocked, thread])
}
