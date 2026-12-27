import type { ChatLanguage } from '../../shared/chat-translation'

// Never put fenced code, inline literals, links, paths or mentions in a translation URL.
// Validate every marker before applying a result: partial recovery could corrupt a draft.
const protectedText = /^(?: {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*(?=\r?$)|(?![\s\S]))|`+[^`\n]+`+|https?:\/\/[^\s<>，。！？、）]+|\b[\w.+-]+@[\w.-]+\.[a-zA-Z]+|@(?:\[[^\]\n]+\]|[\w./-]+)|(?:[a-zA-Z]:)?(?:[.\w~-]*[/\\])+[\w.@~-]+|\b[\w-]+\.(?:[cm]?[jt]sx?|html|css|json|md|py|rs|java|go|sql|ya?ml|toml|sh|vue|svelte|cpp|h|txt)\b|^\s*(?:#{1,6}|[-*+>]|\d+\.)[ \t]+/gim
const marker = /KUNREF\d+X/gi

export function maskTranslationText(source: string) {
  const literals: string[] = []
  const text = source.replace(protectedText, (value) => `KUNREF${literals.push(value) - 1}X`)
  return {
    text,
    restore(value: string): string | null {
      const seen = new Set<number>()
      let valid = true
      const result = value.replace(marker, (token) => {
        const index = Number(token.slice(6, -1))
        if (seen.has(index) || index >= literals.length) valid = false
        seen.add(index)
        return literals[index] ?? ''
      })
      return valid && seen.size === literals.length ? result : null
    }
  }
}

export function needsTranslation(masked: string, target: ChatLanguage): boolean {
  const prose = masked.replace(marker, '')
  return target === 'en' ? /\p{Script=Han}/u.test(prose) : /[a-z]/i.test(prose)
}

/** Keep newlines and all boundary whitespace; a 500-byte UTF-8 limit isn't 500 JS characters. */
export function translationChunks(text: string, maxBytes: number): string[] {
  const output: string[] = []
  for (const line of text.split(/(\r?\n)/)) {
    if (!line) continue
    let part = ''
    let bytes = 0
    let cut = 0
    for (const match of line.matchAll(/KUNREF\d+X|[\s\S]/gu)) {
      const token = match[0]
      const size = Buffer.byteLength(token)
      if (bytes + size > maxBytes) {
        const end = cut > part.length / 3 ? cut : part.length
        output.push(part.slice(0, end))
        part = part.slice(end)
        bytes = Buffer.byteLength(part)
        cut = 0
      }
      part += token
      bytes += size
      if (/[。！？；，.!?;,\s]/u.test(token)) cut = part.length
    }
    if (part) output.push(part)
  }
  return output
}
