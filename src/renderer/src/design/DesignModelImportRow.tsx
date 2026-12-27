import { useState, type ReactElement } from 'react'
import { Box, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { artifactRootKey, normalizeLibraryRoots } from '../artifacts/artifact-index'
import { libraryRootsFromStores, useArtifactLibraryStore } from '../artifacts/artifact-library-store'
import { useChatStore } from '../store/chat-store'
import { canImportDesignModel } from './design-model-import'
import { useDesignModelImport } from './use-design-model-import'

/** A destination selector separate from the library filter: empty projects
 * don't appear in the filter until their first artifact has been created. */
export function DesignModelImportRow({ project }: { project: string }): ReactElement | null {
  const { t } = useTranslation('common')
  const activeRoot = useChatStore(state => state.workspaceRoot)
  const projects = useChatStore(state => state.codeWorkspaceRoots)
  const [selected, setSelected] = useState('')
  const roots = canImportDesignModel() ? normalizeLibraryRoots(libraryRootsFromStores()) : []
  const requested = selected || project || activeRoot
  const workspaceRoot = roots.find(root => artifactRootKey(root) === artifactRootKey(requested)) ?? ''
  const model = useDesignModelImport(`${activeRoot}\0${workspaceRoot}`)
  const [openError, setOpenError] = useState(false)
  if (!model.available) return null

  const start = (): void => {
    if (!workspaceRoot) return
    setOpenError(false)
    const route = useChatStore.getState().route
    const isCurrent = (): boolean => {
      const library = useArtifactLibraryStore.getState()
      const chat = useChatStore.getState()
      return library.source === 'code' && !library.openId && chat.route === route &&
        chat.workspaceRoot === activeRoot && normalizeLibraryRoots(libraryRootsFromStores()).includes(workspaceRoot)
    }
    void model.run({ workspaceRoot, documentId: null, isCurrent }, async (id, current) => {
      await useArtifactLibraryStore.getState().refresh()
      if (!current()) return
      const library = useArtifactLibraryStore.getState()
      const item = library.items.find(entry => entry.kind === 'design' && entry.designDocumentId === id &&
        artifactRootKey(entry.workspaceRoot) === artifactRootKey(workspaceRoot))
      if (item) library.openArtifact(item.id)
      else setOpenError(true)
    })
  }

  return (
    <div className="flex max-w-[780px] flex-wrap items-center gap-2 text-[13px] text-ds-muted">
      <button type="button" data-artifact-new="design-model" disabled={!workspaceRoot || model.busy}
        aria-busy={model.busy} onClick={start}
        className="flex h-9 items-center gap-2 rounded-xl border border-ds-border bg-ds-card px-3 font-semibold text-ds-ink hover:bg-ds-hover disabled:opacity-50">
        {model.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Box className="h-4 w-4" aria-hidden />}
        {model.label}
      </button>
      <label className="flex min-w-0 flex-wrap items-center gap-2">
        {t('designModelImportTarget', { defaultValue: 'New design in' })}
        <select value={workspaceRoot} title={workspaceRoot} disabled={model.busy}
          onChange={event => {
            setSelected(event.target.value)
            setOpenError(false)
          }}
          className="h-9 max-w-full truncate rounded-xl border border-ds-border bg-ds-card px-2 text-ds-ink sm:max-w-[360px]">
          {!workspaceRoot && <option value="" disabled>{t('designModelChooseProject', { defaultValue: 'Select a project' })}</option>}
          {roots.map(root => <option key={root} value={root}>{root}</option>)}
        </select>
      </label>
      {!projects.length && !activeRoot && (
        <button type="button" disabled={model.busy} className="text-accent"
          onClick={() => void useChatStore.getState().chooseWorkspace({ selectThreadAfter: false, persist: false })}>
          {t('designModelChooseProject', { defaultValue: 'Select a project' })}
        </button>
      )}
      {model.error && <p role="alert" className="w-full break-words">{model.error}</p>}
      {openError && <p role="alert" className="w-full">{t('designModelOpenFailed', {
        defaultValue: 'Design saved. Refresh the library to open it.'
      })}</p>}
    </div>
  )
}
