// Extract only on demand from the actual range. A word may occur more than once.
// Do not cross page boundaries, include the controls or submit adjacent text by default.
export function paperSentence(range: Range, text: string, root: Element): string | undefined {
  if (!text || text.length > 120 || !root.contains(range.commonAncestorContainer)) return
  const prefix = range.cloneRange()
  prefix.selectNodeContents(root)
  prefix.setEnd(range.startContainer, range.startOffset)
  const offset = prefix.toString().length
  const content = root.textContent ?? ''
  const segment = new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(content).containing(offset)
  const sentence = segment?.segment.trim()
  if (!sentence || sentence === text || !sentence.includes(text) || sentence.length > 600) return
  return sentence
}

export function selectedPdfSentence(text: string): string | undefined {
  if (typeof window === 'undefined' || !window.getSelection) return
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed || selection.toString().trim() !== text) return
  const range = selection.getRangeAt(0)
  const layer = range.startContainer.parentElement?.closest('.write-pdf-text-layer')
  return layer ? paperSentence(range, text, layer) : undefined
}
