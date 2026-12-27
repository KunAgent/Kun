import { Extension, type Editor, type JSONContent } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { isAllowedUri } from '@tiptap/extension-link'
import { clipboardHasImage } from '../paste-image'
import { parseWorkDocument } from '../../markdown/document-codec'

export type WritePasteMarkdownOptions = {
  isReadOnly: () => boolean
}

export const MARKDOWN_LIKE_RE = /^#{1,6}\s|^\s*[-*+]\s|^\s*\d+\.\s|^```|^\s*>|^\|.*\|\s*$|^\s*\$\$|\[\[[^\]]+\]\]/m

/**
 * HTML copied from a rich surface carries real markup; plain-text copies
 * (terminals, VS Code's `editor.copyWithSyntaxHighlighting` off, chat UIs)
 * either have no html payload or a trivially-wrapped one.
 */
export function hasRichHtml(html: string): boolean {
  if (!html) return false
  return /<(h[1-6]|ul|ol|table|blockquote|pre|img|p[ >])/i.test(html)
}

/** Let the binary image and native rich paste handlers own their payloads. */
export function markdownClipboardText(editor: Editor, event: ClipboardEvent): string | undefined {
  const data = event.clipboardData
  if (!data || !editor.isEditable || editor.state.selection.$from.parent.type.spec.code || editor.isActive('code') ||
      clipboardHasImage(event) || hasRichHtml(data.getData('text/html'))) return
  return data.getData('text/plain')
}

function safeDestinations(node: JSONContent): boolean {
  if (node.type === 'image' && node.attrs?.src && !isAllowedUri(node.attrs.src)) return false
  if (node.marks?.some((m) => m.type === 'link' && m.attrs?.href && !isAllowedUri(m.attrs.href))) return false
  return !node.content || node.content.every(safeDestinations)
}

export function insertParsedMarkdown(editor: Editor, markdown: string): boolean {
  let content
  try {
    const { doc, ctx } = parseWorkDocument(markdown)
    content = doc.content ?? []
    // A paste inserts blocks, not the source document's context. Keep its
    // header as editable raw Markdown without replacing the host's YAML.
    if (ctx.frontmatter) {
      if (!editor.schema.nodes.rawMarkdownBlock) return false
      const raw = ctx.frontmatter.replace(/\r?\n$/, '')
      content = [{ type: 'rawMarkdownBlock', attrs: { raw, reason: 'frontmatter' } }, ...content]
    }
  } catch {
    return false
  }
  if (!content.length || !content.every(safeDestinations)) return false
  // A literal or unfinished `](` in normal prose is not Markdown. Require a
  // real parsed image/link before taking over a plain inline paste.
  if (content[0].attrs?.reason !== 'frontmatter' && !MARKDOWN_LIKE_RE.test(markdown) && !content.some((block) => block.content?.some((node) =>
    node.type === 'image' || node.marks?.some((mark) => mark.type === 'link')
  ))) return false
  const chain = editor.chain().focus()
  if (content.length === 1 && content[0].type === 'paragraph') {
    // Inline paste keeps the current block (pasting a line into a heading
    // must not demote it to a paragraph).
    return chain.insertContent(content[0].content ?? []).run()
  }
  return chain.insertContent(content).run()
}

/**
 * Markdown-aware paste: plain-text payloads that look
 * like markdown parse through the work codec so headings/lists/tables land
 * as real blocks; Shift-held paste always inserts raw text.
 */
export const WritePasteMarkdown = Extension.create<WritePasteMarkdownOptions>({
  name: 'writePasteMarkdown',

  addOptions() {
    return { isReadOnly: () => false }
  },

  addProseMirrorPlugins() {
    const options = this.options
    const editor = this.editor
    return [
      new Plugin({
        key: new PluginKey('writePasteMarkdown'),
        props: {
          handlePaste(_view, event) {
            if (options.isReadOnly()) return false
            const text = markdownClipboardText(editor, event)
            if (!text || (!MARKDOWN_LIKE_RE.test(text) && !text.includes('](') && !/^\uFEFF?---/.test(text))) return false
            return insertParsedMarkdown(editor, text)
          }
        }
      })
    ]
  }
})
