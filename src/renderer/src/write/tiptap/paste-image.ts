import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { writeDocumentContextMatches } from '../write-document-context'

export type WritePasteImageOptions = {
  getWorkspaceRoot: () => string
  getFilePath: () => string
  getDocumentEpoch: () => number
  getImageDirectory: () => string
  isReadOnly: () => boolean
  onSaved: () => void
  onError: (message: string) => void
}

export function clipboardHasImage(event: ClipboardEvent): boolean {
  const items = event.clipboardData?.items
  if (!items) return false
  return Array.from(items).some((item) => item.kind === 'file' && item.type.startsWith('image/'))
}

/**
 * Mirrors the CodeMirror paste flow: clipboard image -> saved into the
 * workspace via IPC -> image node inserted with the returned relative path.
 */
export const WritePasteImage = Extension.create<WritePasteImageOptions>({
  name: 'writePasteImage',

  addOptions() {
    return {
      getWorkspaceRoot: () => '',
      getFilePath: () => '',
      getDocumentEpoch: () => 0,
      getImageDirectory: () => '',
      isReadOnly: () => false,
      onSaved: () => undefined,
      onError: () => undefined
    }
  },

  addProseMirrorPlugins() {
    const options = this.options
    const editor = this.editor
    return [
      new Plugin({
        key: new PluginKey('writePasteImage'),
        props: {
          handlePaste: (_view, event) => {
            if (options.isReadOnly()) return false
            if (!clipboardHasImage(event)) return false
            const workspaceRoot = options.getWorkspaceRoot().trim()
            const filePath = options.getFilePath().trim()
            const documentEpoch = options.getDocumentEpoch()
            if (!workspaceRoot || !filePath) {
              options.onError('Open a workspace file before pasting an image.')
              return true
            }
            if (typeof window.kunGui?.saveWorkspaceClipboardImage !== 'function') return false

            const imageDirectory = options.getImageDirectory().trim()
            void window.kunGui
              .saveWorkspaceClipboardImage({
                workspaceRoot,
                currentFilePath: filePath,
                ...(imageDirectory ? { imageDirectory } : {})
              })
              .then((result) => {
                if (
                  editor.isDestroyed ||
                  !writeDocumentContextMatches(
                    {
                      workspaceRoot: options.getWorkspaceRoot(),
                      activeFilePath: options.getFilePath(),
                      documentEpoch: options.getDocumentEpoch()
                    },
                    { workspaceRoot, filePath, documentEpoch }
                  )
                ) return
                if (!result.ok) {
                  options.onError(result.message)
                  return
                }
                editor
                  .chain()
                  .focus()
                  .setImage({ src: result.markdownPath, alt: 'Pasted image' })
                  .run()
                options.onSaved()
              })
              .catch((error) => {
                if (
                  editor.isDestroyed ||
                  !writeDocumentContextMatches(
                    {
                      workspaceRoot: options.getWorkspaceRoot(),
                      activeFilePath: options.getFilePath(),
                      documentEpoch: options.getDocumentEpoch()
                    },
                    { workspaceRoot, filePath, documentEpoch }
                  )
                ) return
                options.onError(error instanceof Error ? error.message : String(error))
              })
            return true
          }
        }
      })
    ]
  }
})
