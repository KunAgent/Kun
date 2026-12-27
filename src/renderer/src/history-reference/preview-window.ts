import type { HistoryPage } from './history-reference-api'

// At 12 records per page, even a long run of short messages keeps at most 60 records.
// Keep only cursors to evicted newer pages, so scrolling back does not lose access to them.
const MAX_PAGES = 5
const MAX_BYTES = 2 * 1024 * 1024
type Slice = { cursor?: string; page: HistoryPage; bytes: number }
export type PreviewWindow = { pages: Slice[]; newer: Array<string | undefined> }
export type PageDirection = 'earlier' | 'later'

export function updatePreviewWindow(previous: PreviewWindow | undefined, page: HistoryPage,
  cursor?: string, direction?: PageDirection): PreviewWindow {
  const slice = { page, cursor, bytes: page.itemBytes ?? JSON.stringify(page.turns).length * 2 }
  if (!previous || !direction) return { pages: [slice], newer: [] }
  const earlier = direction === 'earlier'
  const pages = earlier ? [slice, ...previous.pages] : [...previous.pages, slice]
  const newer = earlier ? previous.newer.slice() : previous.newer.slice(0, -1)
  let total = pages.reduce((n, p) => n + p.bytes, 0)
  while (pages.length > 1 && (pages.length > MAX_PAGES || total > MAX_BYTES)) {
    const evicted = earlier ? pages.pop()! : pages.shift()!
    if (earlier) newer.push(evicted.cursor)
    total -= evicted.bytes
  }
  return { pages, newer }
}

export function visiblePreviewPage(window: PreviewWindow): HistoryPage {
  const first = window.pages[0]!.page
  return { ...first, turns: window.pages.flatMap(slice => slice.page.turns) }
}
