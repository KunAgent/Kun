import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { writeRichExternalSyncMeta } from './extensions/term-propagation'

// contenteditable does not cover node-view controls, pending async commands,
// or a replace/undo invoked through an editor handle. Reject at the state
// boundary, not in onUpdate (when history and the document have already changed).
export function readingGuard(isReading: () => boolean): Extension {
  return Extension.create({
    name: 'workReadingGuard',
    addProseMirrorPlugins: () => [new Plugin({
      filterTransaction: (tr) => !tr.docChanged || !isReading() || tr.getMeta(writeRichExternalSyncMeta) === true,
      view(view) {
        let editable: boolean | undefined
        const sync = (current: EditorView): void => {
          if (current.editable === editable) return
          editable = current.editable
          current.dom.querySelectorAll<HTMLSelectElement | HTMLButtonElement>('.write-codeblock-lang, .write-callout-icon')
            .forEach((control) => { control.disabled = !current.editable })
          current.dom.querySelectorAll<HTMLInputElement>('.write-callout-title')
            .forEach((input) => { input.readOnly = !current.editable })
          current.dom.querySelectorAll<HTMLElement>('.write-codeblock-fold').forEach((button) => {
            if (current.editable) button.setAttribute('aria-expanded', 'true')
            button.hidden = current.editable
          })
        }
        sync(view)
        return { update: sync }
      }
    })]
  })
}
