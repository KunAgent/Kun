export const DAILY_NOTE_ATTACHMENT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const ATTACHMENT_LINE = /^<!--kun:attachment=([0-9a-f-]{36})-->$/

export function dailyNoteAttachmentLine(id: string): string {
  if (!DAILY_NOTE_ATTACHMENT_ID.test(id)) throw new Error('Invalid daily note attachment id')
  return `<!--kun:attachment=${id}-->`
}

export function readDailyNoteAttachmentId(line: string): string | null {
  const id = ATTACHMENT_LINE.exec(line.trim().replace(/^<!--kun:note-->/, ''))?.[1]
  return id && DAILY_NOTE_ATTACHMENT_ID.test(id) ? id : null
}

export function dailyNoteAttachmentIds(markdown: string): string[] {
  return [...new Set(markdown.split(/\r\n|[\r\n]/).map(readDailyNoteAttachmentId).filter(id => id !== null))]
}

export function stripDailyNoteAttachments(markdown: string, only?: string): string {
  return markdown.replace(/[^\r\n]+(?:\r\n|\r|\n|$)/g, line => {
    const id = readDailyNoteAttachmentId(line)
    return id && (only === undefined || id === only) ? '' : line
  })
}
