import { lazy, Suspense, useEffect, type ReactElement } from 'react'
import { useWriteWorkspaceStore } from '../../../write/write-workspace-store'
import { useChatStore } from '../../../store/chat-store'
import { useWorkViewStore } from '../../../write/work-view-store'
import { closeProject, openProject, useProjectRequest } from './project-request'

const WorkProject = lazy(() => import('./WorkProject'))

export function WorkProjectHost({ input, setInput }: { input: string; setInput: (value: string) => void }): ReactElement | null {
  const root = useWriteWorkspaceStore((s) => s.workspaceRoot)
  const request = useProjectRequest()
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (!root || e.defaultPrevented || e.isComposing || e.altKey || !e.shiftKey || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'f') return
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return
      e.preventDefault()
      e.stopPropagation()
      openProject(root)
    }
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      if (useProjectRequest.getState()?.root === root) closeProject()
    }
  }, [root])
  if (!request || request.root !== root) return null
  return <Suspense fallback={null}>
    <WorkProject key={root} root={root} initialPage={request.page} onAsk={(value) => {
      useChatStore.getState().setRoute('write')
      setInput(input ? `${input}\n\n${value}` : value)
      useWorkViewStore.getState().showSession()
      closeProject()
    }} />
  </Suspense>
}
