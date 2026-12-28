import { useEffect, useMemo } from 'react'
import type { ComposerFileReference } from '../../lib/composer-file-references'
import type { ComposerDraft } from '../../store/composer-drafts'
import { pickWorkComposerReferences, useWorkComposerReferences, workComposerReferencesFor } from '../../write/work-composer-references'

/**
 * @-references for a Work composer, as in Code: type @ to pick a file or folder
 * of the space, drop one from the Files tree, or add local files from "+".
 */
export function useWorkComposerReferenceProps(spaceRoot: string, draft?: ComposerDraft): {
  fileReferenceEnabled: boolean
  fileReferences: ComposerFileReference[]
  onAddFileReference: (reference: ComposerFileReference) => void
  onRemoveFileReference: (relativePath: string) => void
  onPickFileReferences: () => void
} {
  const useReferences = draft ? workComposerReferencesFor(draft) : useWorkComposerReferences
  const references = useReferences((state) => state.references)
  useEffect(() => {
    useReferences.getState().bindSpace(spaceRoot)
  }, [spaceRoot, useReferences])
  return useMemo(() => ({
    fileReferenceEnabled: Boolean(spaceRoot),
    fileReferences: references,
    onAddFileReference: (reference) => useReferences.getState().add(reference),
    onRemoveFileReference: (relativePath) => useReferences.getState().remove(relativePath),
    onPickFileReferences: () => { void pickWorkComposerReferences(spaceRoot, useReferences) }
  }), [references, spaceRoot, useReferences])
}
