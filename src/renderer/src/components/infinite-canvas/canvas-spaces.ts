import { rootKey } from './canvas-model'

// Names are labels, never directory paths, board keys or React identities.
export const defaultSpace = 'default'
export type CanvasSpace = { id: string; name: string }
export type SpaceIndex = { current: string; items: CanvasSpace[] }
const indexKey = (root: string) => `kun.infinite-canvas.spaces.v1:${JSON.stringify(rootKey(root))}`
const initial = (): SpaceIndex => ({ current: defaultSpace, items: [{ id: defaultSpace, name: '' }] })

export function spaceLabel(space: CanvasSpace, zh: boolean): string {
  return space.name || (zh ? '默认工作区' : 'Default workspace')
}

function readIndex(root: string): SpaceIndex {
  const raw = localStorage.getItem(indexKey(root))
  const index = initial()
  if (raw === null) return index
  const stored = JSON.parse(raw)
  if (!Array.isArray(stored?.items)) throw new Error('Invalid canvas workspace index')
  const ids = new Set<string>()
  for (const item of stored.items) {
    const id = item?.id
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) continue
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 100) : ''
    if (id === defaultSpace) index.items[0].name = name
    else if (name) index.items.push({ id, name })
    else continue
    ids.add(id)
  }
  if (ids.has(stored.current)) index.current = stored.current
  return index
}

export function loadSpaces(root: string): SpaceIndex {
  try { return readIndex(root) } catch { return initial() }
}

export type SpaceAction = { type: 'select'; id: string } | { type: 'rename'; id: string; name: string } | { type: 'add'; name: string }

// Re-read before editing so a stale window doesn't erase another window's
// additions. Don't replace an unreadable index or open an unindexed new board.
export function updateSpaces(root: string, action: SpaceAction): SpaceIndex | 'duplicate' | 'failed' {
  try {
    const index = readIndex(root)
    const id = action.type === 'add' ? crypto.randomUUID() : action.id
    const existing = index.items.find(item => item.id === id)
    if (action.type === 'add' ? !!existing : !existing) return 'failed'
    if (action.type !== 'select') {
      const name = action.name.trim().slice(0, 100)
      if (!name) return 'failed'
      // The unnamed default changes label with the language. Reserve both
      // labels so switching languages can't make two tabs indistinguishable.
      const key = name.toLowerCase()
      if (index.items.some(item => item.id !== id &&
        (spaceLabel(item, true).toLowerCase() === key || spaceLabel(item, false).toLowerCase() === key))) return 'duplicate'
      if (existing) existing.name = name
      else index.items.push({ id, name })
    }
    index.current = id
    localStorage.setItem(indexKey(root), JSON.stringify(index))
    return index
  } catch { return 'failed' }
}
