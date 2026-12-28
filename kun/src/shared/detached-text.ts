/** A retained excerpt must not keep its V8 sliced-string parent alive.
 * UTF-16 preserves even a surrogate split by an existing code-unit budget. */
export function detachedText(text: string): string {
  return Buffer.from(text, 'utf16le').toString('utf16le')
}
