/**
 * `callout` — rich node for `> [!type] title` Obsidian/GitHub alerts.
 * Header shows a type icon button (cycles through
 * the Work callout table) and an editable title; the body is normal block
 * content. Serialization emits the blockquote marker form back.
 */
import { Node as TiptapNode, mergeAttributes } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import type { NodeView } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/core'
import { WORK_CALLOUT_TYPES, resolveWorkCalloutType } from '@shared/markdown/work-profile'

const TYPE_ORDER = ['note', 'tip', 'important', 'warning', 'caution']

function iconFor(type: string): string {
  const canonical = resolveWorkCalloutType(type)
  switch (WORK_CALLOUT_TYPES[canonical]?.icon ?? 'note') {
    case 'tip': return '💡'
    case 'important': return '❗'
    case 'warning': return '⚠️'
    case 'caution': return '⛔'
    case 'success': return '✅'
    case 'question': return '❓'
    case 'failure': return '❌'
    case 'danger': return '🔥'
    case 'bug': return '🐞'
    case 'example': return '📋'
    case 'quote': return '💬'
    case 'abstract': return '📄'
    case 'todo': return '☑️'
    case 'info': return 'ℹ️'
    default: return '📝'
  }
}

function createCalloutNodeView(node: PmNode, editor: Editor, getPos: () => number | undefined): NodeView {
  const dom = document.createElement('div')
  dom.className = 'write-callout'

  const header = document.createElement('div')
  header.className = 'write-callout-header'
  header.contentEditable = 'false'

  const iconButton = document.createElement('button')
  iconButton.type = 'button'
  iconButton.className = 'write-callout-icon'
  iconButton.title = 'callout type'
  iconButton.disabled = !editor.options.editable

  const title = document.createElement('input')
  title.className = 'write-callout-title'
  title.placeholder = 'Callout'
  title.spellcheck = false
  title.readOnly = !editor.options.editable

  const body = document.createElement('div')
  body.className = 'write-callout-body'

  header.append(iconButton, title)
  dom.append(header, body)

  const applyType = (typeRaw: string): void => {
    const canonical = resolveWorkCalloutType(typeRaw)
    dom.dataset.calloutType = canonical
    dom.dataset.calloutTone = WORK_CALLOUT_TYPES[canonical]?.tone ?? 'blue'
    iconButton.textContent = iconFor(typeRaw)
    iconButton.title = `callout: ${typeRaw}`
    title.placeholder = typeRaw
  }
  applyType(String(node.attrs.calloutTypeRaw ?? node.attrs.calloutType ?? 'note'))
  title.value = String(node.attrs.title ?? '')

  iconButton.addEventListener('click', (event) => {
    event.preventDefault()
    const pos = getPos()
    if (pos === undefined || !editor.isEditable) return
    const current = resolveWorkCalloutType(String(node.attrs.calloutType ?? 'note'))
    const next = TYPE_ORDER[(TYPE_ORDER.indexOf(current) + 1) % TYPE_ORDER.length]
    editor.view.dispatch(
      editor.state.tr.setNodeAttribute(pos, 'calloutType', next).setNodeAttribute(pos, 'calloutTypeRaw', next)
    )
  })

  title.addEventListener('input', () => {
    if (!editor.isEditable) {
      title.value = String(node.attrs.title ?? '')
      return
    }
    const pos = getPos()
    if (pos === undefined) return
    editor.view.dispatch(
      editor.state.tr.setNodeAttribute(pos, 'title', title.value || null).setMeta('addToHistory', true)
    )
  })
  title.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      editor.commands.focus()
    }
  })

  return {
    dom,
    contentDOM: body,
    update: (updated) => {
      if (updated.type.name !== node.type.name) return false
      node = updated
      applyType(String(updated.attrs.calloutTypeRaw ?? updated.attrs.calloutType ?? 'note'))
      if (document.activeElement !== title) {
        title.value = String(updated.attrs.title ?? '')
      }
      return true
    },
    ignoreMutation: (mutation) => !body.contains(mutation.target),
    stopEvent: (event) => event.target instanceof globalThis.Node && header.contains(event.target)
  }
}

export const Callout = TiptapNode.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  selectable: true,
  draggable: true,
  // Above StarterKit so the callout keyboard rules run before
  // `liftEmptyBlock`/`splitBlock` would pull the caret out of the node.
  priority: 200,

  addAttributes() {
    return {
      calloutType: { default: 'note' },
      calloutTypeRaw: { default: 'note' },
      title: { default: null }
    }
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-callout-type]',
        getAttrs: (el) => ({
          calloutType: el.getAttribute('data-callout-type') ?? 'note',
          calloutTypeRaw: el.getAttribute('data-callout-type-raw') ?? el.getAttribute('data-callout-type') ?? 'note',
          title: el.getAttribute('data-callout-title')
        })
      }
    ]
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, {
      'data-callout-type': String(node.attrs.calloutType ?? 'note'),
      'data-callout-type-raw': String(node.attrs.calloutTypeRaw ?? node.attrs.calloutType ?? 'note'),
      'data-callout-title': node.attrs.title ?? null,
      class: 'write-callout'
    }), 0]
  },

  addNodeView() {
    return ({ node, editor, getPos }) =>
      createCalloutNodeView(node, editor, getPos as () => number | undefined)
  },

  addKeyboardShortcuts() {
    const calloutDepth = ($from: { depth: number; node: (d: number) => PmNode }): number => {
      for (let d = $from.depth; d > 0; d -= 1) {
        if ($from.node(d).type.name === 'callout') return d
      }
      return -1
    }
    return {
      // Enter splits the textblock inside the callout — it never lifts the
      // caret out of the block.
      Enter: () => {
        const { $from } = this.editor.state.selection
        if (calloutDepth($from) < 0) return false
        return this.editor.commands.splitBlock()
      },
      // Backspace at the start of an empty first paragraph lifts the
      // callout's content out into the parent.
      Backspace: () => {
        const { state } = this.editor
        const { $from, empty } = state.selection
        if (!empty || $from.parentOffset !== 0) return false
        const depth = calloutDepth($from)
        if (depth < 0) return false
        if ($from.index(depth) !== 0) return false
        if ($from.parent.type.name !== 'paragraph' || $from.parent.content.size !== 0) return false
        const callout = $from.node(depth)
        const pos = $from.before(depth)
        const tr = state.tr.replaceWith(pos, pos + callout.nodeSize, callout.content)
        this.editor.view.dispatch(tr.scrollIntoView())
        return true
      }
    }
  }
})
