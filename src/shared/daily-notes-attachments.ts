export const MAX_DAILY_NOTE_ATTACHMENT_BYTES = 25 * 1024 * 1024
export const MAX_DAILY_NOTE_ATTACHMENT_BATCH_BYTES = 40 * 1024 * 1024
export const MAX_DAILY_NOTE_ATTACHMENT_FILES = 10
export const MAX_DAILY_NOTE_ATTACHMENT_NAME = 255
export const MAX_DAILY_NOTE_TASK_ATTACHMENTS = 20

export type DailyNoteAttachmentInput = { name: string; bytes: ArrayBuffer }
export type DailyNoteAttachment = {
  name: string
  preview: string | null
  mimeType?: string
  size?: number
}
export type DailyNoteAttachmentFull = {
  name: string
  mimeType: string
  dataUrl: string
}

export interface DailyNotesAttachmentsBridge {
  add(scope: string, files: DailyNoteAttachmentInput[]): Promise<string[]>
  read(scope: string, id: string): Promise<DailyNoteAttachment | null>
  readFull?(scope: string, id: string): Promise<DailyNoteAttachmentFull | null>
  saveAs(scope: string, id: string): Promise<boolean>
}
