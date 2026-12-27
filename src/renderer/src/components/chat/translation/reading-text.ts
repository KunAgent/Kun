import type { ChatLanguage } from '@shared/chat-translation'

export const PROSE = 'p, li, h1, h2, h3, h4, h5, h6'
export const SKIP = '[data-reading-output], pre, .ds-code-block, .katex, svg, math, button, textarea, input, [aria-hidden="true"]'

/** Read the displayed prose, never the source Markdown for tools, images or hidden markup.
 * Keep inline code marked so Main can protect it, and don't double-send nested list items. */
export function paragraphText(element: Element): string {
  function visit(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    const child = node as Element
    if (child.matches(`${SKIP}, ul, ol, p, table, blockquote`)) return ''
    if (child.matches('br')) return '\n'
    if (child.matches('code')) return '`' + (child.textContent ?? '').replaceAll('`', '') + '`'
    return Array.from(child.childNodes, visit).join('')
  }
  return Array.from(element.childNodes, visit).join('').trim()
}

export function readingParagraphs(root: HTMLElement, target: ChatLanguage, automatic: boolean, only?: Element) {
  const items: { element: Element; text: string }[] = []
  for (const element of only ? [only] : root.querySelectorAll(PROSE)) {
    if (!root.contains(element) || element.closest(SKIP)) continue
    const text = paragraphText(element)
    const plain = text.replace(/`[^`]*`|https?:\/\/\S+/g, '')
    const han = plain.match(/\p{Script=Han}/gu)?.length ?? 0
    const latin = plain.match(/[a-z]/gi)?.length ?? 0
    if (target === 'zh' ? !latin : !han) continue
    // Do not send already-localized paragraphs just because they contain technical terms.
    if (automatic && (target === 'zh' ? latin <= han * 2 : han * 2 <= latin)) continue
    items.push({ element, text })
  }
  return items
}

export function selectedSentence(range: Range, selected: string): string | undefined {
  const parent = range.startContainer.parentElement?.closest(`${PROSE}, .ds-user-message-bubble`)
  if (!parent || !parent.contains(range.endContainer) || parent.closest(SKIP)) return
  const before = range.cloneRange()
  before.selectNodeContents(parent)
  before.setEnd(range.startContainer, range.startOffset)
  const start = before.toString().length
  const text = parent.textContent ?? ''
  for (const part of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)) {
    if (part.index > start || part.index + part.segment.length <= start) continue
    const sentence = part.segment.trim()
    if (sentence.length > 600 || !sentence.includes(selected) || sentence === selected) return
    // Never include the body of an adjacent code span or another translation in the context.
    if (parent.querySelector(`${SKIP}, code`)) return
    return sentence
  }
}
