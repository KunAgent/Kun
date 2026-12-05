import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, ClipboardEvent } from 'react'
import { Download, Paperclip, X } from 'lucide-react'
import {
  MAX_DAILY_NOTE_ATTACHMENT_BATCH_BYTES,
  MAX_DAILY_NOTE_ATTACHMENT_BYTES,
  MAX_DAILY_NOTE_ATTACHMENT_FILES,
  MAX_DAILY_NOTE_ATTACHMENT_NAME,
  type DailyNoteAttachment,
  type DailyNoteAttachmentFull,
  type DailyNotesAttachmentsBridge
} from '@shared/daily-notes-attachments'

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'text/plain': 'txt'
}

const labels = (locale: string) => locale.startsWith('zh') ? {
  heading: '附件', add: '添加图片/附件', local: '仅本机保存', cloud: '已启用云端同步',
  working: '正在导入附件…', failed: '无法添加附件，请重试。',
  fileLimit: '单个附件最多 25 MB，每次最多 10 个、合计 40 MB。',
  taskLimit: '单条待办最多支持 20 个附件。',
  loading: '正在加载附件…', missing: '附件暂不可用', retry: '重试',
  preview: '查看大图', close: '关闭', save: '另存为',
  saveFailed: '无法另存附件，请重试。', remove: '移除附件'
} : {
  heading: 'Attachments', add: 'Add image / file', local: 'Saved on this device only', cloud: 'Cloud sync enabled',
  working: 'Adding attachments…', failed: 'Could not add attachments. Try again.',
  fileLimit: 'Up to 25 MB per file, 10 files and 40 MB per import.',
  taskLimit: 'Up to 20 attachments per task.',
  loading: 'Loading attachment…', missing: 'Attachment unavailable', retry: 'Retry',
  preview: 'View full image', close: 'Close', save: 'Save as',
  saveFailed: 'Could not save the attachment. Try again.', remove: 'Remove attachment'
}

type InsertAttachments = (ids: string[]) => boolean

export type NoteAttachmentSession = {
  scope: string
  cloudSynced: boolean
  copy: ReturnType<typeof labels>
  peek(id: string): DailyNoteAttachment | null | undefined
  add(files: File[], insert: InsertAttachments): Promise<void>
  read(id: string, force?: boolean): Promise<DailyNoteAttachment | null>
  readFull(id: string): Promise<DailyNoteAttachmentFull | null>
  saveAs(id: string): Promise<boolean>
  openPreview(id: string): void
}

function normalizeAttachmentName(file: File): string {
  const trimmed = file.name.trim()
  if (trimmed) return trimmed
  const ext = MIME_EXTENSIONS[file.type.toLowerCase()]
  return ext ? `image.${ext}` : 'attachment'
}

export function useNoteAttachmentSession(
  bridge: DailyNotesAttachmentsBridge | undefined,
  scope: string | undefined,
  locale: string,
  cloudSynced = false,
  onPreview?: (id: string) => void
) {
  const pending = useRef(new Set<Promise<void>>())
  const active = useRef(false)
  const previewRef = useRef(onPreview)
  previewRef.current = onPreview
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const session = useMemo<NoteAttachmentSession | undefined>(() => {
    if (!bridge || !scope) return undefined
    const copy = labels(locale)
    const cache = new Map<string, DailyNoteAttachment | null>()
    const inflight = new Map<string, Promise<DailyNoteAttachment | null>>()
    const read = (id: string, force = false): Promise<DailyNoteAttachment | null> => {
      if (!force && cache.has(id)) return Promise.resolve(cache.get(id) ?? null)
      const running = inflight.get(id)
      if (!force && running) return running
      const request = bridge.read(scope, id).then(
        item => {
          cache.set(id, item)
          return item
        },
        () => {
          cache.set(id, null)
          return null
        }
      ).finally(() => {
        if (inflight.get(id) === request) inflight.delete(id)
      })
      inflight.set(id, request)
      return request
    }
    return {
      scope,
      cloudSynced,
      copy,
      peek: id => (cache.has(id) ? cache.get(id) ?? null : undefined),
      read,
      readFull: id => (bridge.readFull ? bridge.readFull(scope, id) : Promise.resolve(null)),
      saveAs: id => bridge.saveAs(scope, id),
      openPreview: id => previewRef.current?.(id),
      async add(files, insert) {
        const named = files.map(file => ({ file, name: normalizeAttachmentName(file) }))
        const size = named.reduce((total, item) => total + item.file.size, 0)
        if (named.length > MAX_DAILY_NOTE_ATTACHMENT_FILES || size > MAX_DAILY_NOTE_ATTACHMENT_BATCH_BYTES ||
          named.some(item => item.file.size > MAX_DAILY_NOTE_ATTACHMENT_BYTES || item.name.length > MAX_DAILY_NOTE_ATTACHMENT_NAME)) {
          throw new Error(copy.fileLimit)
        }
        const run = (async () => {
          const input = await Promise.all(named.map(async item => ({ name: item.name, bytes: await item.file.arrayBuffer() })))
          if (!active.current) return
          const ids = await bridge.add(scope, input)
          await Promise.allSettled(ids.map(id => read(id, true)))
          if (active.current && !insert(ids)) throw new Error(copy.failed)
        })()
        pending.current.add(run)
        try { await run } finally { pending.current.delete(run) }
      }
    }
  }, [bridge, scope, locale, cloudSynced])
  return { session, pending }
}

function transferFiles(transfer: DataTransfer): File[] {
  const files = Array.from(transfer.files ?? [])
  return files.length ? files : Array.from(transfer.items ?? []).flatMap(item => {
    const file = item.kind === 'file' ? item.getAsFile() : null
    return file ? [file] : []
  })
}

export function clipboardFilesToImport(data: Pick<DataTransfer, 'files' | 'items' | 'getData'>): File[] {
  const files = transferFiles(data as DataTransfer)
  if (!files.length) return []
  const plain = (data.getData?.('text/plain') ?? '').trim()
  if (!plain) return files
  const plainLines = plain.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const fileNames = new Set(files.map(file => file.name.trim()).filter(Boolean))
  const looksLikeCopiedFileNames =
    fileNames.size > 0 &&
    plainLines.length > 0 &&
    plainLines.length <= files.length &&
    plainLines.every(line => fileNames.has(line))
  return looksLikeCopiedFileNames ? files : []
}

export function useNoteAttachmentInput(
  session: NoteAttachmentSession | undefined,
  disabled: boolean,
  insert: InsertAttachments,
  canAcceptCount?: (count: number) => boolean
) {
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState('')
  const busy = useRef(false)
  const add = (files: File[]) => {
    if (!session || disabled || busy.current || !files.length) return
    if (canAcceptCount && !canAcceptCount(files.length)) {
      setError(session.copy.taskLimit)
      return
    }
    busy.current = true
    setError('')
    setImporting(true)
    void session.add(files, insert).catch((error: unknown) => {
      setError(error instanceof Error && error.message === session.copy.fileLimit ? session.copy.fileLimit : session.copy.failed)
    }).finally(() => { busy.current = false; setImporting(false) })
  }
  const events = {
    onPasteCapture: (event: ClipboardEvent<HTMLElement>) => {
      if (!session || !event.clipboardData) return
      const files = clipboardFilesToImport(event.clipboardData)
      if (!files.length) return
      event.preventDefault()
      event.stopPropagation()
      add(files)
    },
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!session || !event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = disabled || importing ? 'none' : 'copy'
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!session || !event.dataTransfer) return
      const files = transferFiles(event.dataTransfer)
      if (!files.length && !event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      add(files)
    }
  }
  return { add, events, importing, error }
}

export function NoteAttachments({ session, ids, input, disabled, remove }: {
  session: NoteAttachmentSession
  ids: string[]
  input: ReturnType<typeof useNoteAttachmentInput>
  disabled: boolean
  remove(id: string): void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const { copy } = session
  return <section className="note-attachments" aria-label={copy.heading}>
    <div className="note-attachments-bar">
      <input ref={picker} type="file" multiple hidden onChange={event => {
        input.add(Array.from(event.currentTarget.files ?? []))
        event.currentTarget.value = ''
      }} />
      <button type="button" className="note-quiet-button" disabled={disabled || input.importing}
        onClick={() => picker.current?.click()}><Paperclip size={15} aria-hidden />{copy.add}</button>
      <span className="note-attachments-scope">{session.cloudSynced ? copy.cloud : copy.local}</span>
    </div>
    {input.importing && <span className="note-attachment-feedback" role="status">{copy.working}</span>}
    {input.error && <span className="note-attachment-feedback is-error" role="alert">{input.error}</span>}
    {ids.length > 0 && <ul className="note-attachment-list">
      {ids.map(id => <NoteAttachmentRow key={id} id={id} session={session} disabled={disabled} remove={remove} />)}
    </ul>}
  </section>
}

function NoteAttachmentRow({ id, session, disabled, remove }: {
  id: string; session: NoteAttachmentSession; disabled: boolean; remove(id: string): void
}) {
  const [item, setItem] = useState<DailyNoteAttachment | null | undefined>(() => session.peek(id))
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const { copy } = session
  useEffect(() => {
    let current = true
    const cached = session.peek(id)
    if (cached !== undefined) setItem(cached)
    void session.read(id).then(loaded => { if (current) setItem(loaded) }, () => { if (current) setItem(null) })
    return () => { current = false }
  }, [id, session])
  const name = item?.name
  const preview = item?.preview?.startsWith('data:image/webp;base64,') ? item.preview : null
  return <li className={'note-attachment' + (preview ? ' has-preview' : '')}>
    {preview && <button type="button" className="note-attachment-thumb" title={copy.preview}
      aria-label={`${copy.preview}: ${name ?? id}`} onClick={() => session.openPreview(id)}>
      <img src={preview} alt={name ?? ''} loading="lazy" draggable={false} />
    </button>}
    <div className="note-attachment-file">
      <Paperclip size={14} aria-hidden />
      <span title={name}>{name ?? (item === null ? copy.missing : '…')}</span>
      {item && <button type="button" title={copy.save} aria-label={`${copy.save}: ${item.name}`} disabled={disabled || saving}
        onClick={() => {
          setSaving(true)
          setSaveFailed(false)
          void session.saveAs(id).catch(() => setSaveFailed(true)).finally(() => setSaving(false))
        }}><Download size={15} aria-hidden /></button>}
      <button type="button" title={copy.remove} aria-label={name ? `${copy.remove}: ${name}` : copy.remove}
        disabled={disabled} onClick={() => remove(id)}><X size={15} aria-hidden /></button>
    </div>
    {saveFailed && <span className="note-attachment-feedback is-error" role="alert">{copy.saveFailed}</span>}
  </li>
}

export function NoteAttachmentLightbox({ id, session, onClose }: {
  id: string
  session: NoteAttachmentSession
  onClose: () => void
}) {
  const [preview, setPreview] = useState<DailyNoteAttachment | null>(() => session.peek(id) ?? null)
  const [full, setFull] = useState<DailyNoteAttachmentFull | null>(null)
  const [saving, setSaving] = useState(false)
  const { copy } = session

  useEffect(() => {
    let active = true
    setPreview(session.peek(id) ?? null)
    setFull(null)
    void session.read(id).then(item => { if (active && item) setPreview(item) })
    void session.readFull(id).then(item => { if (active && item) setFull(item) })
    return () => { active = false }
  }, [id, session])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  const src = full?.dataUrl ?? (preview?.preview?.startsWith('data:image/webp;base64,') ? preview.preview : null)
  const name = full?.name ?? preview?.name ?? ''
  return (
    <div className="note-attachment-lightbox" role="dialog" aria-modal="true" aria-label={name || copy.preview}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <div className="note-attachment-lightbox-bar">
        <span className="note-attachment-lightbox-name" title={name}>{name || copy.preview}</span>
        <div className="note-attachment-lightbox-actions">
          <button type="button" disabled={saving} onClick={() => {
            setSaving(true)
            void session.saveAs(id).finally(() => setSaving(false))
          }}><Download size={14} aria-hidden />{copy.save}</button>
          <button type="button" aria-label={copy.close} onClick={onClose}><X size={16} aria-hidden /></button>
        </div>
      </div>
      <div className="note-attachment-lightbox-stage" onClick={event => { if (event.target === event.currentTarget) onClose() }}>
        {src ? <img src={src} alt={name} draggable={false} /> : <span>{copy.loading}</span>}
      </div>
    </div>
  )
}
