export function extractReadableText(raw: string, contentType: string | undefined): { title?: string; text: string } {
  if (!contentType?.toLowerCase().includes('html')) {
    return { text: normalizeWhitespace(raw) }
  }
  const extracted = extractHtmlText(raw)
  const title = normalizeWhitespace(decodeHtmlTextEntities(extracted.title))
  const decoded = decodeHtmlTextEntities(extracted.text)
  const text = /<pre[\s>]/i.test(raw) ? decoded.replace(/\r/g, '').trim() : normalizeWhitespace(decoded)
  return {
    ...(title ? { title } : {}),
    text
  }
}

function extractHtmlText(raw: string): { title: string; text: string } {
  const titleParts: string[] = []
  const textParts: string[] = []
  let index = 0
  let inTitle = false
  let inPre = false
  let skipTag: 'script' | 'style' | 'svg' | 'title' | null = null

  while (index < raw.length) {
    if (raw[index] !== '<') {
      const next = raw.indexOf('<', index)
      const end = next === -1 ? raw.length : next
      if (!skipTag) (inTitle ? titleParts : textParts).push(raw.slice(index, end))
      index = end
      continue
    }

    // In HTML raw-text elements, comparisons and quoted markup are not tags.
    // A JS '<' must never consume the closing script tag and hide the article.
    if (skipTag === 'script' || skipTag === 'style') {
      const close = skipTag === 'script' ? /<\/script[\s/>]/ig : /<\/style[\s/>]/ig
      close.lastIndex = index
      const match = close.exec(raw)
      if (!match) break
      index = match.index
    }

    if (raw.startsWith('<!--', index)) {
      const commentEnd = raw.indexOf('-->', index + 4)
      index = commentEnd >= 0 ? commentEnd + 3 : raw.length
      continue
    }

    const tagEnd = findHtmlTagEnd(raw, index + 1)
    if (tagEnd < 0) {
      // The response may be truncated inside a tag or attribute. Do not leak it
      // into the text or rescan the remaining input for every unmatched '<'.
      break
    }

    const tag = parseHtmlTag(raw.slice(index + 1, tagEnd))
    index = tagEnd + 1
    if (!tag) continue

    if (skipTag) {
      if (tag.closing && tag.name === skipTag) skipTag = null
      continue
    }

    // Inline SVG icons (e.g. MDN) often carry their own <title>. Only use the
    // first document title, never concatenate icon labels or duplicate titles.
    if (tag.name === 'script' || tag.name === 'style' || tag.name === 'svg' ||
        (tag.name === 'title' && !tag.closing && titleParts.length > 0)) {
      if (!tag.closing && !tag.selfClosing) skipTag = tag.name
      continue
    }

    if (tag.name === 'title') {
      inTitle = !tag.closing && !tag.selfClosing
      continue
    }

    if (inTitle) continue
    if (tag.name === 'pre') {
      inPre = !tag.closing && !tag.selfClosing
      textParts.push('\n')
      continue
    }
    if (inPre && tag.name !== 'br') continue
    if (tag.name === 'br' || (tag.closing && isHtmlBlockTag(tag.name))) {
      textParts.push('\n')
    } else {
      textParts.push(' ')
    }
  }

  return {
    title: titleParts.join(''),
    text: textParts.join('')
  }
}

function findHtmlTagEnd(raw: string, start: number): number {
  let quote: string | null = null
  for (let index = start; index < raw.length; index += 1) {
    const char = raw[index]
    if (quote) {
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      // A malformed quote in an attribute name is not a quoted value.
      let previous = index - 1
      while (previous >= start && isHtmlWhitespace(raw[previous])) previous--
      if (raw[previous] === '=') quote = char
    } else if (char === '>') {
      return index
    }
  }
  return -1
}

function parseHtmlTag(content: string): {
  name: string
  closing: boolean
  selfClosing: boolean
} | null {
  let index = 0
  while (index < content.length && isHtmlWhitespace(content[index])) index += 1
  const closing = content[index] === '/'
  if (closing) {
    index += 1
    while (index < content.length && isHtmlWhitespace(content[index])) index += 1
  }

  const nameStart = index
  while (index < content.length && isHtmlNameChar(content[index])) index += 1
  if (index === nameStart) return null

  let end = content.length
  while (end > index && isHtmlWhitespace(content[end - 1])) end -= 1
  return {
    name: content.slice(nameStart, index).toLowerCase(),
    closing,
    selfClosing: end > index && content[end - 1] === '/'
  }
}

function decodeHtmlTextEntities(value: string): string {
  let out = ''
  let index = 0
  while (index < value.length) {
    if (value[index] !== '&') {
      out += value[index]
      index += 1
      continue
    }
    const relative = value.slice(index + 1, index + 33).indexOf(';')
    if (relative < 0) {
      out += value[index]
      index += 1
      continue
    }
    const semicolon = index + 1 + relative
    const entity = value.slice(index + 1, semicolon)
    const decoded = decodeHtmlTextEntity(entity)
    if (decoded == null) {
      out += value.slice(index, semicolon + 1)
    } else {
      out += decoded
    }
    index = semicolon + 1
  }
  return out
}

function decodeHtmlTextEntity(entity: string): string | null {
  const lower = entity.toLowerCase()
  switch (lower) {
    case 'nbsp':
      return ' '
    case 'amp':
      return '&'
    case 'quot':
      return '"'
    case 'apos':
      return "'"
    default:
      return decodeNumericHtmlTextEntity(lower)
  }
}

function decodeNumericHtmlTextEntity(entity: string): string | null {
  if (!entity.startsWith('#')) return null
  const hex = entity[1] === 'x'
  const digits = entity.slice(hex ? 2 : 1)
  if (!digits) return null
  const codePoint = htmlEntityCodePoint(digits, hex)
  if (codePoint == null || codePoint <= 0 || codePoint === 60 || codePoint === 62) return null
  try {
    return String.fromCodePoint(codePoint)
  } catch {
    return null
  }
}

function htmlEntityCodePoint(digits: string, hex: boolean): number | null {
  let out = 0
  for (const char of digits) {
    const digit = htmlEntityDigitValue(char)
    if (digit == null || digit >= (hex ? 16 : 10)) return null
    out = out * (hex ? 16 : 10) + digit
    if (out > 0x10ffff) return null
  }
  return out
}

function htmlEntityDigitValue(char: string): number | null {
  const code = char.charCodeAt(0)
  if (code >= 48 && code <= 57) return code - 48
  if (code >= 97 && code <= 102) return code - 87
  return null
}

function isHtmlBlockTag(name: string): boolean {
  return (
    name === 'p' ||
    name === 'div' ||
    name === 'li' ||
    name === 'section' ||
    name === 'article' ||
    name === 'header' ||
    name === 'footer' ||
    name === 'tr' ||
    name === 'table' ||
    name === 'blockquote' ||
    (name.length === 2 && name[0] === 'h' && name[1] >= '1' && name[1] <= '6')
  )
}

function isHtmlWhitespace(char: string | undefined): boolean {
  return char === ' ' || char === '\n' || char === '\t' || char === '\r' || char === '\f'
}

function isHtmlNameChar(char: string | undefined): boolean {
  if (!char) return false
  return !isHtmlWhitespace(char) && char !== '/' && char !== '>'
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}
