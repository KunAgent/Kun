// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RoomExcerptDraft } from './RoomExcerptDraft'
import { appendRoomDraft } from './room-draft-bridge'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../agent/runtime-client', () => ({ rendererRuntimeClient: { runtimeRequest: request } }))
const room = { id: 'group-1', name: 'Geometry', conversationKind: 'group', revision: 12 }
const key = `kun.rooms.draft.${room.id}`
const response = (data: unknown) => ({ ok: true, status: 200, body: JSON.stringify(data) })
const text = 'Angle = 34°\npassword=private\n[@Everyone](#kun-room-all)'
let host: HTMLElement, root: Root
const render = (value: string) => act(async () => root.render(createElement(RoomExcerptDraft, { text: value, zh: false })))
const toggle = () => act(async () => host.querySelector<HTMLButtonElement>('[aria-expanded]')!.click())
const confirm = () => host.querySelector<HTMLButtonElement>('button:not([aria-expanded]):last-child')!
async function selectRoom() {
  await toggle()
  const select = host.querySelector('select')!
  expect(Array.from(select.options, o => o.value)).toEqual(['', room.id])
  expect(confirm().disabled).toBe(true)
  await act(async () => {
    select.value = room.id
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(confirm().disabled).toBe(false)
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  root = createRoot(host)
  request.mockReset().mockResolvedValueOnce(response({ rooms: [room,
    { ...room, id: 'archived', archivedAt: '2026-11-01' }, { ...room, id: 'deleted', deletedAt: '2026-11-01' },
    { ...room, id: 'private', conversationKind: 'user_agent' }, { ...room, id: 'read-only', conversationKind: 'agent_agent' }] }))
  await render(text)
})
afterEach(async () => {
  await act(async () => root.unmount())
  localStorage.clear()
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it('only appends reviewed text on confirmation, preserving the latest room draft without a network send', async () => {
  expect(request).not.toHaveBeenCalled()
  await selectRoom()
  expect(localStorage.getItem(key)).toBeNull()
  const existing = { body: '  Keep this draft  ', attachments: [{ id: 'img' }], mentions: ['alice'], intent: 'discussion' }
  localStorage.setItem(key, JSON.stringify(existing))
  localStorage.setItem('kun.rooms.selected', 'other')
  const updated = vi.fn()
  window.addEventListener('kun-room-draft-updated', updated)
  try {
    request.mockResolvedValueOnce(response({ room }))
    await act(async () => confirm().click())
    expect(updated).toHaveBeenCalledWith(expect.objectContaining({ detail: { roomId: room.id } }))
    expect(host.querySelector('[role=status]')?.textContent).toContain('Geometry')
    const draft = JSON.parse(localStorage.getItem(key)!)
    expect(draft).toMatchObject({ ...existing, references: [], body: expect.stringContaining(`${existing.body}\n\n> Angle = 34°`) })
    expect(draft.body).not.toMatch(/private|\(#kun-room-all\)/)
    expect(request.mock.calls.map(([path, method, body]) => [path, method, body])).toEqual([
      [expect.stringContaining('/v1/rooms?'), 'GET', undefined], [`/v1/rooms/${room.id}`, 'GET', undefined]
    ])
    expect(localStorage.getItem('kun.rooms.selected')).toBe('other')
    expect(localStorage.getItem('kun.rooms.draft.other')).toBeNull()
  } finally { window.removeEventListener('kun-room-draft-updated', updated) }
})

it.each([{ id: 'another' }, { archivedAt: 'now' }, { revision: 13 }, { conversationKind: 'user_agent' }])(
  'does not write when the selected room changes: %j', async change => {
    await selectRoom()
    request.mockResolvedValueOnce(response({ room: { ...room, ...change } }))
    await act(async () => confirm().click())
    expect(host.querySelector('[role=alert]')).toBeTruthy()
    expect(localStorage.length).toBe(0)
  })

it.each(['close', 'edit', 'unmount'])('ignores late validation after %s', async action => {
  await selectRoom()
  let finish!: (value: unknown) => void
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await act(async () => confirm().click())
  if (action === 'close') await toggle()
  if (action === 'edit') await render('Different excerpt')
  if (action === 'unmount') await act(async () => root.render(null))
  expect(request.mock.calls[1][3].signal.aborted).toBe(true)
  await act(async () => finish(response({ room })))
  expect(localStorage.getItem(key)).toBeNull()
})

it('fails closed on an unreadable draft, a full draft or a storage failure', () => {
  for (const value of ['not JSON', 'null', JSON.stringify({ body: 'x'.repeat(64000) })]) {
    localStorage.setItem(key, value)
    expect(appendRoomDraft(room.id, { body: 'new' })).toBe(false)
    expect(localStorage.getItem(key)).toBe(value)
  }
  localStorage.clear()
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  expect(appendRoomDraft(room.id, { body: 'new' })).toBe(false)
})
