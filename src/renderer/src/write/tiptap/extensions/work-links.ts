import { collectHeadings } from '../../../components/write/WriteOutlineRail'
/**
 * Link interactions for the Work editor:
 *
 * - Plain click on a link opens an editing bubble (text, address input,
 *   open, copy, unlink); Cmd/Ctrl+click or middle click opens the target
 *   directly. `Mod-K` opens the bubble for the selection.
 * - `[text](url)` typed into a paragraph becomes a link mark.
 * - Cmd/Ctrl+click on a `wikiLink` atom resolves and opens the file;
 *   hovering a `footnoteReference` looks the `[^id]:` definition up in the
 *   document's raw blocks and shows it as a tooltip.
 */
import { Extension, getMarkRange, InputRule } from '@tiptap/core'
import { isAllowedUri } from '@tiptap/extension-link'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { Editor, JSONContent } from '@tiptap/core'
import { parseMarkdownToMdast } from '../../markdown/remark-pipeline'
import { workInlineContent } from '../../markdown/mdast-to-pm'
import { markdownClipboardText } from '../blocks/write-paste'
import type { Node as PmNode } from '@tiptap/pm/model'
import {
  resolveWorkLinkTarget,
  resolveWikiLinkFilePath
} from '../../work-link'
import { bodyZoom, toLayoutPx } from '../../../lib/body-zoom'

export type WorkLinkNavigation = {
  getFilePath: () => string
  getWorkspaceRoot: () => string
  getDocumentEpoch?: () => number
  openFile: (path: string, heading?: string, page?: number, line?: number, lineEnd?: number) => void
  openExternal?: (url: string) => void
}

// Tiptap supplies a bounded window of text before the cursor. Only parse
// after a closing parenthesis; CommonMark handles balance, escapes and titles.
function trailingLink(text: string) {
  if (!text.endsWith(')') || !text.includes('](')) return null
  const body = `x ${text}` // Force inline parsing even for a list/heading prefix.
  const paragraph = parseMarkdownToMdast(body).children.at(-1)
  if (paragraph?.type !== 'paragraph') return null
  const link = paragraph.children.at(-1)
  if (link?.type !== 'link' || !link.url || !isAllowedUri(link.url) || link.position?.end.offset !== body.length) return null
  const offset = link.position.start.offset
  if (offset === undefined || body[offset] !== '[') return null
  const nodes = workInlineContent([link], body)
  if (!nodes.length || nodes.some((node) => node.type !== 'text')) return null
  return { index: offset - 2, text: body.slice(offset), data: { nodes } }
}

function insertLink(editor: Editor, text: string, href: string): boolean {
  const { $from } = editor.state.selection
  if (!editor.isEditable || !isAllowedUri(href) || $from.parent.type.spec.code || editor.isActive('code') ||
      !$from.parent.type.allowsMarkType(editor.schema.marks.link)) return false
  return editor.chain().focus().insertContent({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] }).run()
}

function openTarget(editor: Editor, nav: WorkLinkNavigation, href: string): void {
  const target = resolveWorkLinkTarget(href, nav.getFilePath(), nav.getWorkspaceRoot())
  switch (target.kind) {
    case 'external':
      ;(nav.openExternal ?? ((url: string) => {
        void window.kunGui?.openExternal?.(url)?.catch(() => undefined)
      }))(target.url)
      return
    case 'anchor': {
      const pos = collectHeadings(editor).find((h) => h.slug === target.slug)?.pos ?? -1
      if (pos >= 0) {
        editor.chain().focus().setTextSelection(pos + 1).scrollIntoView().run()
      }
      return
    }
    case 'workspace-file':
      nav.openFile(target.path, target.slug, target.page, target.line, target.lineEnd)
      return
    default:
      return
  }
}

type LinkAnchor = { href: string; from: number; to: number }

function linkAt(editor: Editor, pos: number): LinkAnchor | null {
  const { doc } = editor.state
  const link = editor.schema.marks.link
  if (!link || pos < 0 || pos > doc.content.size) return null
  // A single link may span several text nodes with different inline styles.
  const range = getMarkRange(doc.resolve(pos), link)
  if (!range) return null
  const mark = doc.nodeAt(range.from)?.marks.find((m) => m.type === link)
  return mark ? { ...range, href: String(mark.attrs.href ?? '') } : null
}

const openBubbles = new WeakMap<Editor, () => void>()

export function closeWorkLinkBubble(editor: Editor): void {
  openBubbles.get(editor)?.()
}

function openLinkBubble(editor: Editor, nav: WorkLinkNavigation, anchor: LinkAnchor | null): void {
  closeWorkLinkBubble(editor)
  const { doc, selection } = editor.state
  const path = nav.getFilePath()
  const root = nav.getWorkspaceRoot()
  const epoch = nav.getDocumentEpoch?.()
  const host = editor.view.dom.parentElement
  if (!host) return
  const overlay = document.createElement('div')
  overlay.className = 'write-link-overlay'
  const box = document.createElement('div')
  box.className = 'write-link-bubble'
  const input = document.createElement('input')
  input.className = 'write-link-input'
  input.spellcheck = false
  input.placeholder = 'https://'
  input.value = anchor?.href ?? ''
  const openButton = document.createElement('button')
  openButton.type = 'button'
  openButton.className = 'write-link-button'
  openButton.textContent = 'open'
  const copyButton = document.createElement('button')
  copyButton.type = 'button'
  copyButton.className = 'write-link-button'
  copyButton.textContent = 'copy'
  const unlinkButton = document.createElement('button')
  unlinkButton.type = 'button'
  unlinkButton.className = 'write-link-button'
  unlinkButton.textContent = 'unlink'
  box.append(input, openButton, copyButton, unlinkButton)
  overlay.appendChild(box)
  host.appendChild(overlay)

  const anchorPos = anchor?.from ?? editor.state.selection.from
  try {
    const coords = editor.view.coordsAtPos(Math.min(anchorPos, editor.state.doc.content.size))
    const hostRect = host.getBoundingClientRect()
    const zoom = bodyZoom()
    box.style.left = `${Math.max(0, toLayoutPx(coords.left - hostRect.left, zoom))}px`
    box.style.top = `${toLayoutPx(coords.bottom - hostRect.top, zoom) + 4}px`
  } catch {
    // Keep default position.
  }

  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    editor.off('transaction', invalidate)
    editor.off('destroy', close)
    openBubbles.delete(editor)
    overlay.remove()
  }
  const isCurrent = (): boolean => {
    if (closed || editor.isDestroyed || !editor.isEditable || editor.state.doc !== doc ||
        nav.getFilePath() !== path || nav.getWorkspaceRoot() !== root || nav.getDocumentEpoch?.() !== epoch) return false
    if (!anchor) return editor.state.selection.eq(selection)
    const current = linkAt(editor, anchor.from)
    return current?.from === anchor.from && current.to === anchor.to && current.href === anchor.href
  }
  const invalidate = (): void => {
    if (!isCurrent()) close()
  }
  openBubbles.set(editor, close)
  editor.on('transaction', invalidate)
  editor.on('destroy', close)
  const applyHref = (): void => {
    const href = input.value.trim()
    if (!isCurrent()) return close()
    if (!href || !isAllowedUri(href)) return
    // Editing a reference-style link (`[text][id]`) through the bubble must
    // produce a plain inline link — otherwise the kept identifier would
    // serialize back to `[text][id]` while the definition no longer matches
    // the new address.
    const attrs = { href, identifier: null, label: null, reference: null }
    const chain = editor.chain().focus()
    if (anchor) {
      chain.setTextSelection({ from: anchor.from, to: anchor.to }).extendMarkRange('link').setLink(attrs).run()
    } else if (!editor.state.selection.empty) {
      chain.extendMarkRange('link').setLink(attrs).run()
    } else {
      insertLink(editor, href, href)
    }
    close()
  }

  openButton.addEventListener('click', () => {
    if (!isCurrent()) return close()
    const href = input.value.trim()
    close()
    if (href) openTarget(editor, nav, href)
  })
  copyButton.addEventListener('click', () => {
    if (!isCurrent()) return close()
    void navigator.clipboard?.writeText(input.value).catch(() => undefined)
    copyButton.textContent = 'copied'
    setTimeout(() => { copyButton.textContent = 'copy' }, 1200)
  })
  unlinkButton.addEventListener('click', () => {
    if (!isCurrent()) return close()
    if (anchor) {
      editor.chain().focus().setTextSelection({ from: anchor.from, to: anchor.to }).extendMarkRange('link').unsetLink().run()
    } else {
      editor.chain().focus().unsetLink().run()
    }
    close()
  })
  input.addEventListener('keydown', (event) => {
    if (closed) return
    if (event.key === 'Enter') {
      event.preventDefault()
      applyHref()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      close()
      editor.commands.focus()
    }
  })
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay) {
      event.preventDefault()
      applyHref()
    }
  })
  input.focus()
  input.select()
}

function footnoteDefinitionFor(editor: Editor, identifier: string): string | null {
  const needle = `[^${identifier}]:`
  let found: string | null = null
  editor.state.doc.descendants((node) => {
    if (found !== null) return false
    if (node.type.name === 'rawMarkdownBlock') {
      const raw = String(node.attrs.raw ?? '')
      const index = raw.indexOf(needle)
      if (index >= 0) {
        found = raw.slice(index + needle.length).split('\n')[0]?.trim() || null
      }
      return false
    }
    return true
  })
  return found
}

export const WriteWorkLinks = Extension.create<{ navigation?: WorkLinkNavigation }>({
  name: 'writeWorkLinks',

  addOptions() {
    return { navigation: undefined }
  },

  addInputRules() {
    const editor = this.editor
    return [new InputRule({
      find: (text) => editor.isEditable ? trailingLink(text) : null,
      handler: ({ state, range, match }) => {
        const { link } = state.schema.marks
        const nodes = match.data?.nodes as JSONContent[] | undefined
        if (!nodes || !state.selection.$from.parent.type.allowsMarkType(link)) return null
        const { tr } = state
        const label = nodes[0].text
        if (nodes.length === 1 && label && match[0].startsWith(`[${label}](`)) {
          // Earlier input rules may already have styled part of the label.
          // Retain those marks rather than replacing the text with a plain copy.
          const end = range.from + 1 + label.length
          const attrs = nodes[0].marks?.find((m) => m.type === 'link')?.attrs
          tr.delete(end, range.to).delete(range.from, range.from + 1)
            .addMark(range.from, end - 1, link.create(attrs))
        } else {
          tr.replaceWith(range.from, range.to, nodes.map((node) => state.schema.nodeFromJSON(node)))
        }
        tr.removeStoredMark(link)
      }
    })]
  },

  addCommands() {
    return { openLinkBubble: () => ({ editor }) => {
      const navigation = this.options.navigation
      if (!navigation || !editor.isEditable) return false
      openLinkBubble(editor, navigation, linkAt(editor, editor.state.selection.from))
      return true
    } }
  },

  addKeyboardShortcuts() {
    return { 'Mod-k': () => this.editor.commands.openLinkBubble() }
  },

  addProseMirrorPlugins() {
    const navigation = this.options.navigation
    const editor = this.editor
    return [
      new Plugin({
        key: new PluginKey('writeWorkLinks'),
        props: {
          handlePaste(_view, event) {
            const text = markdownClipboardText(editor, event)
            if (!text?.startsWith('[') || !editor.state.selection.$from.parent.type.allowsMarkType(editor.schema.marks.link)) return false
            const match = trailingLink(text)
            return match?.index === 0 && editor.chain().focus().insertContent(match.data.nodes).run()
          },
          handleDOMEvents: {
            mousedown(view, event) {
              if (!(event instanceof MouseEvent)) return false
              const button = event.button
              const modified = event.metaKey || event.ctrlKey || button === 1
              if (!modified) return false
              const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
              if (pos === undefined) return false
              const $pos = view.state.doc.resolve(pos)
              const node = $pos.nodeAfter ?? $pos.nodeBefore
              if (node?.type.name === 'wikiLink') {
                event.preventDefault()
                if (navigation) {
                  const resolved = resolveWikiLinkFilePath(
                    String(node.attrs.target ?? ''),
                    navigation.getFilePath(),
                    navigation.getWorkspaceRoot()
                  )
                  if (resolved) navigation.openFile(resolved.path, node.attrs.heading ?? undefined)
                }
                return true
              }
              const link = linkAt(editor, pos)
              if (link) {
                event.preventDefault()
                if (navigation) openTarget(editor, navigation, link.href)
                return true
              }
              return false
            },
            click(view, event) {
              if (!(event instanceof MouseEvent) || event.button !== 0) return false
              if (event.metaKey || event.ctrlKey) return false
              const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
              if (pos === undefined) return false
              const link = linkAt(editor, pos)
              if (!link || !navigation) return false
              event.preventDefault()
              if (editor.isEditable) openLinkBubble(editor, navigation, link)
              else openTarget(editor, navigation, link.href)
              return true
            },
            mouseover(view, event) {
              const target = event.target as HTMLElement | null
              const ref = target?.closest?.('.work-footnote-ref')
              if (!ref) return false
              const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
              if (pos === undefined) return false
              const $pos = view.state.doc.resolve(pos)
              const node: PmNode | null = $pos.nodeAfter ?? $pos.nodeBefore
              if (node?.type.name !== 'footnoteReference') return false
              const definition = footnoteDefinitionFor(editor, String(node.attrs.identifier ?? ''))
              if (definition) (ref as HTMLElement).title = definition
              return false
            }
          }
        }
      })
    ]
  }
})

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    writeWorkLinks: { openLinkBubble: () => ReturnType }
  }
}
