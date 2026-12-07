import { writeFile } from 'node:fs/promises'
import { DAILY_NOTE_ATTACHMENT_ID } from '../../../kun/src/contracts/daily-notes-attachments'
import { DAILY_NOTES_CHANNELS as channels } from '../../shared/daily-notes'
import type { DailyNoteAttachment } from '../../shared/daily-notes-attachments'
import { DailyNoteAttachmentStore, validateDailyNoteAttachments } from './attachments'
import type { DailyNotesIpcRegistrar } from './organization-ipc'

type AttachmentSurface = {
  requireSurface(event: unknown): void
  verifyScope(scope: string): void
  notebook(): { directory: string; runExclusive?<T>(run: () => Promise<T>): Promise<T> }
  chooseSavePath(event: unknown, name: string): Promise<string | undefined>
  fetchFromCloud?: (id: string) => Promise<DailyNoteAttachment | null>
}

export function registerDailyNoteAttachmentIpc(registrar: DailyNotesIpcRegistrar, surface: AttachmentSurface): void {
  function authorize(event: unknown, scope: unknown) {
    const verify = () => {
      surface.requireSurface(event)
      if (typeof scope !== 'string' || scope.length === 0 || scope.length > 160) throw new Error('Invalid notebook scope')
      surface.verifyScope(scope)
    }
    verify()
    const notebook = surface.notebook()
    return { notebook, verify, store: new DailyNoteAttachmentStore(notebook.directory) }
  }

  function attachmentId(input: unknown): string {
    if (typeof input !== 'string' || !DAILY_NOTE_ATTACHMENT_ID.test(input)) throw new Error('Invalid attachment id')
    return input
  }

  async function ensureLocal(store: DailyNoteAttachmentStore, id: string, verify: () => void): Promise<DailyNoteAttachment | null> {
    const local = await store.read(id)
    verify()
    if (local || !surface.fetchFromCloud) return local
    const fetched = await surface.fetchFromCloud(id)
    verify()
    return fetched ?? (await store.read(id))
  }

  registrar.handle(channels.attachmentAdd, async (event, scope, input) => {
    const { notebook, verify, store } = authorize(event, scope)
    const files = validateDailyNoteAttachments(input)
    const add = () => store.add(files, verify)
    return notebook.runExclusive ? notebook.runExclusive(add) : add()
  })
  registrar.handle(channels.attachmentRead, async (event, scope, input) => {
    const { store, verify } = authorize(event, scope)
    const attachment = await ensureLocal(store, attachmentId(input), verify)
    verify()
    return attachment
  })
  registrar.handle(channels.attachmentReadFull, async (event, scope, input) => {
    const { store, verify } = authorize(event, scope)
    const id = attachmentId(input)
    let full = await store.readFull(id)
    verify()
    if (!full && surface.fetchFromCloud) {
      await surface.fetchFromCloud(id)
      verify()
      full = await store.readFull(id)
    }
    verify()
    return full
  })
  registrar.handle(channels.attachmentSaveAs, async (event, scope, input) => {
    const { store, verify } = authorize(event, scope)
    const id = attachmentId(input)
    const attachment = await ensureLocal(store, id, verify)
    verify()
    if (!attachment) return false
    const target = await surface.chooseSavePath(event, attachment.name)
    verify()
    if (!target) return false
    const file = await store.exportFile(id)
    verify()
    await writeFile(target, file.bytes, { mode: 0o600 })
    return true
  })
}
