/** Both the file writer and the browser use the first eight hex digits of
 * SHA-256 over these keys, matching existing Design directory conventions.
 * A conversation title is display metadata, not part of a board's address. */
export function threadWhiteboardKey(threadId: string): string {
  return `design-open-document\0${threadId.trim()}`
}

export function legacyWhiteboardKey(threadId: string, title: string): string {
  return `design-open-document\0${threadId}\0${title.trim().toLowerCase().replace(/\s+/gu, ' ')}`
}

export function whiteboardScreenKey(documentId: string, name: string): string {
  return `design-open-screen\0${documentId}\0${name.trim().toLowerCase().replace(/\s+/gu, ' ')}`
}
