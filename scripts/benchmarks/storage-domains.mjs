// Real schemas, closed before copying. These inputs are synthetic and disposable.
import { mkdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { AccountNoteStore } from '../../kun/src/adapters/file/account-notes/account-store.ts'
import { SqliteRoomStore } from '../../kun/src/rooms/room-store-sqlite.ts'
import { DidaSyncStore } from '../../src/main/daily-notes/dida365/sync-store.ts'

export async function exportDomains(root, temp) {
  const dir = join(root, 'domains')
  await mkdir(dir)
  const rooms = new SqliteRoomStore({ path: join(dir, 'rooms.sqlite') })
  const id = 'offline-room'
  try {
    await rooms.commit({ requestId: 'create', checks: [{ kind: 'room', id, expectedRevision: null }],
      puts: [{ kind: 'room', id, roomId: id, value: { id } }],
      events: [{ roomId: id, kind: 'room_created', payload: { id } }], result: { id } })
  } finally { await rooms.close() }
  const notes = new AccountNoteStore(dir, 'offline')
  try {
    notes.db.prepare('INSERT INTO documents VALUES(?,?,?)').run('2025-01-02', '测试', '[]')
  } finally { await notes.close() }
  const sync = new DidaSyncStore(temp)
  sync.close()
  await rename(sync.dbPath, join(dir, 'sync.sqlite'))
}
