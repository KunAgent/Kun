import type { FileHandle } from 'node:fs/promises'
import { isPublicTurnItem, type TurnItem } from '../../contracts/items.js'
import type { ItemHistoryPage, ItemHistoryPageOptions } from '../../ports/session-store.js'
import { buildPublicItemHistoryPage, timelineSafeItem } from '../../services/item-history-page.js'
import { buildItemContentPage, isItemContentRequest } from '../../services/item-history-content.js'
import { itemMatchesHistoryScope } from '../../services/item-history-scope.js'

const DEFAULT_ITEM_HISTORY_MAX_RECORD_BYTES = 16 * 1024 * 1024
const serializedBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8')

/**
 * Scan an append-only item log without retaining every item payload. A set of
 * stable ids preserves first-seen ordering, while each rolling window keeps at
 * most one page plus a sentinel used to derive `hasMore`.
 */
export async function readItemPageFromJsonl(
  handle: FileHandle,
  sourceBytes: number,
  options: ItemHistoryPageOptions
): Promise<ItemHistoryPage> {
  const maxItems = Math.max(1, Math.floor(options.maxItems))
  const maxBytes = Math.max(1, Math.floor(options.maxBytes))
  const contentMode = isItemContentRequest(options)
  let contentItem: TurnItem | undefined
  const seenIds = new Set<string>()
  const latestWindow = createItemPageWindow()
  const beforeWindow = createItemPageWindow()
  let beforeFound = options.before === undefined
  const anchor = { item: null as TurnItem | null }
  const anchorTurnId = options.before ? undefined : options.anchorTurnId?.trim()
  const maxPinItems = Math.max(2, Math.floor(maxItems / 3))
  const anchorTurnTexts: TurnItem[] = []
  const tail = { turnId: undefined as string | undefined, reply: null as TurnItem | null }
  let remainder = ''

  const pushTurnText = (bucket: TurnItem[], safeItem: TurnItem): void => {
    bucket.push(safeItem)
    while (bucket.length > maxPinItems) bucket.shift()
  }
  const updateTurnText = (bucket: TurnItem[], safeItem: TurnItem): void => {
    const idx = bucket.findIndex((entry) => entry.id === safeItem.id)
    if (idx >= 0) bucket[idx] = safeItem
  }

  const acceptLine = (line: string): void => {
    if (!line.trim()) return
    if (Buffer.byteLength(line, 'utf-8') > DEFAULT_ITEM_HISTORY_MAX_RECORD_BYTES) {
      throw new Error(`item history record exceeds ${DEFAULT_ITEM_HISTORY_MAX_RECORD_BYTES} bytes`)
    }
    let item: TurnItem
    try {
      item = JSON.parse(line) as TurnItem
    } catch {
      return
    }
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) return

    if (contentMode) {
      if (item.id === options.itemId) contentItem = isPublicTurnItem(item) && itemMatchesHistoryScope(item, options) ? item : undefined
      return
    }
    if (!itemMatchesHistoryScope(item, options)) return
    const safeItem = isPublicTurnItem(item) ? timelineSafeItem(item, maxBytes) : item
    const firstSeen = !seenIds.has(item.id)
    if (firstSeen) {
      seenIds.add(item.id)
      if (isPublicTurnItem(item)) {
        appendPageWindowItem(latestWindow, safeItem, maxItems, maxBytes)
        if (anchorTurnId && tail.turnId !== item.turnId) {
          tail.turnId = item.turnId
          tail.reply = null
        }
        if (anchorTurnId && item.kind === 'assistant_text' && item.text.trim()) {
          tail.reply = safeItem
        }
        if (anchorTurnId && item.turnId === anchorTurnId) {
          if (!anchor.item && item.kind === 'user_message') {
            anchor.item = safeItem
          }
          if (item.kind === 'user_message' || (item.kind === 'assistant_text' && item.text.trim())) {
            pushTurnText(anchorTurnTexts, safeItem)
          }
        }
      }
      if (!beforeFound && item.id === options.before) {
        beforeFound = true
      } else if (!beforeFound && isPublicTurnItem(item)) {
        appendPageWindowItem(beforeWindow, safeItem, maxItems, maxBytes)
      }
      return
    }

    // Updates are appended after the original record. Refresh a retained
    // candidate in place so terminal state is current without moving its
    // original timeline position.
    if (isPublicTurnItem(item)) {
      updatePageWindowItem(latestWindow, safeItem, maxItems, maxBytes)
      updatePageWindowItem(beforeWindow, safeItem, maxItems, maxBytes)
      if (anchor.item && item.id === anchor.item.id) {
        anchor.item = safeItem
      }
      if (tail.reply && item.id === tail.reply.id) tail.reply = safeItem
      updateTurnText(anchorTurnTexts, safeItem)
    }
  }

  try {
    const stream = handle.createReadStream({
      encoding: 'utf-8',
      start: 0,
      end: sourceBytes - 1,
      autoClose: false,
      highWaterMark: 64 * 1024
    })
    try {
      for await (const chunk of stream) {
        remainder += typeof chunk === 'string' ? chunk : chunk.toString('utf-8')
        let newline = remainder.indexOf('\n')
        while (newline >= 0) {
          acceptLine(remainder.slice(0, newline))
          remainder = remainder.slice(newline + 1)
          newline = remainder.indexOf('\n')
        }
        if (Buffer.byteLength(remainder, 'utf-8') > DEFAULT_ITEM_HISTORY_MAX_RECORD_BYTES) {
          throw new Error(`item history record exceeds ${DEFAULT_ITEM_HISTORY_MAX_RECORD_BYTES} bytes`)
        }
      }
      acceptLine(remainder)
    } finally {
      stream.destroy()
    }
  } finally {
    await handle.close().catch(() => undefined)
  }

  if (contentMode) return buildItemContentPage(contentItem, options)
  const selectedWindow = options.before && beforeFound ? beforeWindow : latestWindow
  const windowItems = selectedWindow.ids.flatMap((id) => {
    const item = selectedWindow.items.get(id)
    return item ? [item] : []
  })
  // Materialize pinned items from outside the rolling window (opening anchor,
  // guided user inputs, and stage/closing assistant text of the target turn)
  // in chronological order; buildPublicItemHistoryPage re-applies the budget.
  const prefixPins: TurnItem[] = []
  const prefixIds = new Set<string>()
  const pushPrefix = (candidate: TurnItem | null | undefined): void => {
    if (!candidate || selectedWindow.items.has(candidate.id) || prefixIds.has(candidate.id)) return
    prefixIds.add(candidate.id)
    prefixPins.push(candidate)
  }
  const hasToolTraffic = windowItems.some((item) => item.kind === 'tool_call' || item.kind === 'tool_result')
  const anchoredPage = Boolean(
    !options.before &&
    anchor.item &&
    !selectedWindow.items.has(anchor.item.id)
  )
  if (anchorTurnId) {
    if (anchoredPage) pushPrefix(anchor.item)
    if (hasToolTraffic) {
      for (const candidate of anchorTurnTexts) pushPrefix(candidate)
    }
    if (tail.reply && tail.reply.turnId === tail.turnId) pushPrefix(tail.reply)
  }
  const page = buildPublicItemHistoryPage(
    [...prefixPins, ...windowItems],
    {
      ...(anchorTurnId ? { anchorTurnId } : {}),
      maxItems,
      maxBytes
    }
  )
  if (selectedWindow.droppedBefore && page.items[0] && !page.hasMore) {
    // On a pinned page the cursor stays at the retained continuous window so
    // the next older page covers every pin and the gap between them and the
    // window.
    const cursor = page.items.find((item) => !prefixIds.has(item.id)) ?? page.items[0]
    return { ...page, nextCursor: cursor.id, hasMore: true }
  }
  return page
}

type ItemPageWindow = {
  ids: string[]
  items: Map<string, TurnItem>
  itemBytes: number
  droppedBefore: boolean
}

function createItemPageWindow(): ItemPageWindow {
  return { ids: [], items: new Map(), itemBytes: 0, droppedBefore: false }
}

function appendPageWindowItem(
  window: ItemPageWindow,
  item: TurnItem,
  maxItems: number,
  maxBytes: number
): void {
  window.ids.push(item.id)
  window.items.set(item.id, item)
  window.itemBytes += serializedBytes(item)
  trimPageWindow(window, maxItems, maxBytes)
}

function updatePageWindowItem(
  window: ItemPageWindow,
  item: TurnItem,
  maxItems: number,
  maxBytes: number
): void {
  const previous = window.items.get(item.id)
  if (!previous) return
  window.items.set(item.id, item)
  window.itemBytes += serializedBytes(item) - serializedBytes(previous)
  trimPageWindow(window, maxItems, maxBytes)
}

function trimPageWindow(
  window: ItemPageWindow,
  maxItems: number,
  maxBytes: number
): void {
  while (
    window.ids.length > maxItems ||
    (window.itemBytes > maxBytes && window.ids.length > 1)
  ) {
    const removed = window.ids.shift()
    if (!removed) break
    const removedItem = window.items.get(removed)
    if (removedItem) window.itemBytes -= serializedBytes(removedItem)
    window.items.delete(removed)
    window.droppedBefore = true
  }
}
