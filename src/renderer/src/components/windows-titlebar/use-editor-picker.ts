import { useCallback, useEffect, useMemo, useState } from 'react'
import type { EditorInfo } from '@shared/editor'
import { readPreferredEditorId, writePreferredEditorId } from '../../lib/editor-preferences'
import { openWorkspacePathInEditor } from '../../lib/open-workspace-path'

export type EditorPickerState = {
  editors: EditorInfo[]
  selectedEditor: EditorInfo | undefined
  failedIconIds: Set<string>
  chooseEditor: (editor: EditorInfo) => void
  markIconFailed: (editorId: string) => void
  openWorkspaceInSelectedEditor: (workspaceRoot: string) => Promise<void>
}

export function useEditorPicker(): EditorPickerState {
  const [editors, setEditors] = useState<EditorInfo[]>([])
  const [selectedEditorId, setSelectedEditorId] = useState(() => readPreferredEditorId() ?? '')
  const [failedIconIds, setFailedIconIds] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    let cancelled = false
    if (typeof window === 'undefined' || typeof window.kunGui?.listEditors !== 'function') return
    void window.kunGui.listEditors()
      .then((result) => {
        if (cancelled) return
        const available = result.editors.filter((editor) => editor.available)
        const stored = readPreferredEditorId()
        const nextId =
          stored && available.some((editor) => editor.id === stored)
            ? stored
            : result.defaultEditorId
        setEditors(available)
        setSelectedEditorId(nextId)
        writePreferredEditorId(nextId)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const selectedEditor = useMemo(
    () => editors.find((editor) => editor.id === selectedEditorId) ?? editors[0],
    [editors, selectedEditorId]
  )

  const chooseEditor = useCallback((editor: EditorInfo): void => {
    setSelectedEditorId(editor.id)
    writePreferredEditorId(editor.id)
  }, [])

  const markIconFailed = useCallback((editorId: string): void => {
    setFailedIconIds((prev) => {
      if (prev.has(editorId)) return prev
      const next = new Set(prev)
      next.add(editorId)
      return next
    })
  }, [])

  const openWorkspaceInSelectedEditor = useCallback(async (workspaceRoot: string): Promise<void> => {
    const root = workspaceRoot.trim()
    if (!root) return
    await openWorkspacePathInEditor({ path: root }, root)
  }, [])

  return {
    editors,
    selectedEditor,
    failedIconIds,
    chooseEditor,
    markIconFailed,
    openWorkspaceInSelectedEditor
  }
}
