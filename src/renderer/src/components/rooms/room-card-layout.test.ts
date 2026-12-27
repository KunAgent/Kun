import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (file: string): string => readFileSync(new URL(file, import.meta.url), 'utf8')

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

function findSelector(css: string, declaration: RegExp, filter: RegExp): string {
  const source = stripComments(css)
  for (const match of source.matchAll(/([^{}@]+)\{([^{}]+)\}/g)) {
    const selector = match[1].trim().replace(/\s+/g, ' ')
    const body = match[2]
    if (filter.test(selector) && declaration.test(body)) return selector
  }
  throw new Error(`No rule matching ${filter} with ${declaration}`)
}

/** Compute (a, b, c) CSS selector specificity, respecting :where() (0) and :is()/:not()/:has() (max arg). */
function specificity(selector: string): [number, number, number] {
  let a = 0, b = 0, c = 0
  let i = 0
  const maxList = (inner: string): [number, number, number] => {
    let best: [number, number, number] = [0, 0, 0]
    let depth = 0, start = 0
    const parts: string[] = []
    for (let k = 0; k < inner.length; k += 1) {
      if (inner[k] === '(') depth += 1
      else if (inner[k] === ')') depth -= 1
      else if (inner[k] === ',' && depth === 0) { parts.push(inner.slice(start, k)); start = k + 1 }
    }
    parts.push(inner.slice(start))
    for (const part of parts) {
      const score = specificity(part.trim())
      if (compareSpecificity(score, best) > 0) best = score
    }
    return best
  }
  while (i < selector.length) {
    const ch = selector[i]
    if (ch === '#') { a += 1; i += 1; while (i < selector.length && /[\w-]/.test(selector[i])) i += 1; continue }
    if (ch === '.') { b += 1; i += 1; while (i < selector.length && /[\w-]/.test(selector[i])) i += 1; continue }
    if (ch === '[') {
      b += 1
      const end = selector.indexOf(']', i)
      i = end < 0 ? selector.length : end + 1
      continue
    }
    if (ch === ':') {
      const isPseudoEl = selector[i + 1] === ':'
      i += isPseudoEl ? 2 : 1
      const nameStart = i
      while (i < selector.length && /[\w-]/.test(selector[i])) i += 1
      const name = selector.slice(nameStart, i)
      if (selector[i] === '(') {
        let depth = 1, k = i + 1
        while (k < selector.length && depth > 0) {
          if (selector[k] === '(') depth += 1
          else if (selector[k] === ')') depth -= 1
          k += 1
        }
        const inner = selector.slice(i + 1, k - 1)
        if (name === 'where') { /* zero specificity */ }
        else if (name === 'is' || name === 'not' || name === 'has') {
          const [ia, ib, ic] = maxList(inner)
          a += ia; b += ib; c += ic
        } else {
          b += 1
        }
        i = k
      } else {
        if (isPseudoEl) c += 1
        else b += 1
      }
      continue
    }
    if (/[a-zA-Z]/.test(ch)) {
      c += 1
      while (i < selector.length && /[\w-]/.test(selector[i])) i += 1
      continue
    }
    i += 1
  }
  return [a, b, c]
}

function compareSpecificity(left: [number, number, number], right: [number, number, number]): number {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

describe('rooms card and private-chat layout cascade', () => {
  const chatSurface = read('./rooms-chat-surface.css')
  const codeSurface = read('./rooms-code-surface.css')
  const directTurns = read('./rooms-direct-turns.css')
  const workbench = read('./rooms-workbench.css')
  const appConnections = read('./rooms-app-connections.css')
  const mobileConversation = read('../../mobile/rooms/mobile-room-conversation.css')
  const replies = read('./rooms-replies.css')

  it('keeps private-chat member content flex: 1 1 auto above chat-surface shrink-to-fit regardless of chunk order', () => {
    const shrinkSelector = findSelector(chatSurface, /flex:\s*0 1 auto/, /\.rooms-message-content$/)
    const privateSelector = findSelector(directTurns, /flex:\s*1 1 auto/, /\.rooms-message-member\s*>\s*\.rooms-message-content$/)
    expect(compareSpecificity(specificity(privateSelector), specificity(shrinkSelector))).toBeGreaterThan(0)
    // Group chats and non-private rooms must also keep card rows full-width so inline-size receipt cards never collapse.
    expect(shrinkSelector).toContain('.rooms-workbench-card')
    expect(shrinkSelector).toContain('.rooms-app-connection-card')
  })

  it('keeps private-chat member bubble rules above code-surface non-user bubble rules', () => {
    const codeBubble = findSelector(codeSurface, /border-radius:/, /\.rooms-message-row.*\.rooms-message-bubble$/)
    const privateBubble = findSelector(directTurns, /border-radius:\s*0/, /\.rooms-message-member\s+\.rooms-message-bubble$/)
    expect(compareSpecificity(specificity(privateBubble), specificity(codeBubble))).toBeGreaterThan(0)
  })

  it('gives workbench and app-connection card bubbles full width outside .rooms-workspace (mobile and reply threads)', () => {
    const workbenchBubble = findSelector(workbench, /width:\s*100%/, /\.rooms-message-bubble:has\(\.rooms-workbench-card\)/)
    const appBubble = findSelector(appConnections, /width:\s*min\(520px,\s*100%\)/, /\.rooms-message-bubble:has\(\.rooms-app-connection-card\)/)
    const mobileBubble = findSelector(mobileConversation, /padding:/, /^\.kun-mobile-room-conversation\s+\.rooms-message-bubble$/)
    const replyBubble = findSelector(replies, /padding:/, /^\.rooms-reply-thread\s+\.rooms-message-bubble$/)

    expect(workbenchBubble).not.toContain('.rooms-workspace')
    expect(appBubble).not.toContain('.rooms-workspace')
    expect(compareSpecificity(specificity(workbenchBubble), specificity(mobileBubble))).toBeGreaterThan(0)
    expect(compareSpecificity(specificity(workbenchBubble), specificity(replyBubble))).toBeGreaterThan(0)
    expect(compareSpecificity(specificity(appBubble), specificity(mobileBubble))).toBeGreaterThan(0)
    expect(compareSpecificity(specificity(appBubble), specificity(replyBubble))).toBeGreaterThan(0)
    // Receipt cards use inline-size containment; the bubble must stay width: 100% rather than fit-content.
    expect(workbench).toMatch(/\.rooms-workbench-card\[data-receipt\]\s*\{[^}]*container:\s*receipt\s*\/\s*inline-size/)
  })
})
