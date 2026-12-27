// A Git conflict divider can otherwise be parsed as a setext heading underline.
export function hasWorkConflict(text: string): boolean {
  return /^<{7,}(?:[ \t].*)?\r?$/m.test(text) && /^={7,}[ \t]*\r?$/m.test(text) && /^>{7,}(?:[ \t].*)?\r?$/m.test(text)
}
