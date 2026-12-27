import type { RoomContentReference } from '@shared/rooms-api'
import { readBrowserStorageItem, writeBrowserStorageItem } from '../../lib/browser-storage'

type StoredDraft = { body?: string; references?: RoomContentReference[]; [key: string]: unknown }
const referenceKey = (reference: RoomContentReference): string => JSON.stringify({ ...reference, titleSnapshot: undefined })

/** Merge into the latest local draft. Never issue a message or change the selected room. */
export function appendRoomDraft(roomId: string, input: { references?: RoomContentReference[]; body?: string }): boolean {
  const key = `kun.rooms.draft.${roomId}`
  let draft: StoredDraft
  try { draft = JSON.parse(readBrowserStorageItem(key) ?? '{}') } catch { return false }
  if (!draft || typeof draft !== 'object' || Array.isArray(draft) ||
      (draft.body !== undefined && typeof draft.body !== 'string') ||
      (draft.references !== undefined && !Array.isArray(draft.references))) return false
  const existing = draft.references ?? []
  const merged = [...existing, ...(input.references ?? []).filter(reference =>
    !existing.some(item => referenceKey(item) === referenceKey(reference)))]
  const previous = draft.body ?? '', added = input.body?.trim() ?? ''
  const body = !added || previous.includes(added) ? previous : [previous, added].filter(Boolean).join('\n\n')
  if (body.length > 64000 || merged.length > 20) return false
  const value = JSON.stringify({ mentions: [], taskId: '', repositoryId: '', intent: 'auto', attachments: [], requestId: '', fingerprint: '',
    ...draft, body, references: merged })
  writeBrowserStorageItem(key, value)
  if (readBrowserStorageItem(key) !== value) return false
  window.dispatchEvent(new CustomEvent('kun-room-draft-updated', { detail: { roomId } }))
  return true
}
