import type { Turn } from '../chat/message-timeline-turns'
import type { ChatBlock } from '../../agent/types'
import type { KnowledgeSourceNavigationLocation } from '../../lib/knowledge-source-navigation'
import { writePromptQuotesFromComposerContexts } from '../../write/write-composer-context-quotes'
import { parseWritePromptForDisplay, type WritePromptDisplayQuote } from '../../write/quoted-selection'
import { quoteRelativePath, resolveQuoteLocation } from '../../write/work-quote-locator'

type Answer = Extract<ChatBlock, { kind: 'assistant' }>
export type WorkCitation = {
  name: string
  label: string
  relative?: string
  path?: string
  location?: KnowledgeSourceNavigationLocation
}

function citation(quote: WritePromptDisplayQuote, root: string): WorkCitation | undefined {
  const name = quote.sourceTitle.replaceAll('\\', '/').split('/').at(-1)?.trim()
  if (!name || !/\.(pdf|md|markdown|mdx)$/i.test(name) || !quote.text.trim()) return
  const safe = name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replaceAll('`', 'ˋ').slice(0, 180)
  const pdf = /\.pdf$/i.test(name)
  const start = pdf ? quote.pageStart : quote.lineStart
  const last = pdf ? quote.pageEnd : quote.lineEnd
  const path = quote.sourceId ? resolveQuoteLocation(root, quote.sourceId) : quote.sourceFilePath
  const relative = path && quoteRelativePath(root, path)
  const result: WorkCitation = { name: safe, label: safe }
  if (relative && relative.split('/').at(-1) === name) {
    result.relative = relative
    result.path = path
  }
  if (!start || !Number.isSafeInteger(start) || start < 1) return result
  const end = last && Number.isSafeInteger(last) && last > start ? last : start
  result.location = pdf ? { kind: 'pdf', pageStart: start, pageEnd: end, excerpt: quote.text }
    : { kind: 'text', lineStart: start, lineEnd: end, excerpt: quote.text }
  result.label += ` · ${pdf ? 'p.' : 'L'}${start}${end > start ? `–${end}` : ''}`
  return result
}

/** Never fall back to the active editor, retrieval results, or a previous turn. */
export function workAnswerCitations(turn: Turn, answer: Answer, root: string): WorkCitation[] {
  const user = turn.user
  if (!user || !answer.text.trim() || answer.id === 'live-assistant') return []
  const owner = user.turnId ?? user.meta?.turnId ?? turn.turnId
  if (owner && answer.turnId && owner !== answer.turnId) return []
  const contexts = user.meta?.composerContexts
  const quotes = contexts?.length ? writePromptQuotesFromComposerContexts(contexts)
    : parseWritePromptForDisplay(user.text)?.quotes ?? []
  const seen = new Set<string>()
  const result: WorkCitation[] = []
  const files = new Map<string, Set<string>>()
  const identities: string[] = []
  for (const quote of quotes) {
    const item = citation(quote, root)
    if (!item) continue
    // Older records may only have a display name. Do not infer that two
    // anonymous quotes with different passages came from the same document.
    const id = quote.sourceId ?? quote.sourceFilePath ?? (quote.sourceTitle.includes('/')
      ? quote.sourceTitle : JSON.stringify([quote.sourceTitle, quote.text]))
    const key = JSON.stringify([id, item.label])
    if (seen.has(key)) continue
    seen.add(key)
    const group = files.get(item.name) ?? new Set<string>()
    group.add(id)
    files.set(item.name, group)
    identities.push(id)
    result.push(item)
  }
  return result.map((item, index) => {
    const group = files.get(item.name)!
    if (group.size < 2) return item
    const number = [...group].indexOf(identities[index]) + 1
    return { ...item, label: `${item.label} [${number}]` }
  })
}

export function workAnswerSources(turn: Turn, answer: Answer): string[] {
  return workAnswerCitations(turn, answer, '').map((item) => item.label)
}

export function answerWithSources(answer: string, label: string, sources: string[]): string {
  return `${answer.trimEnd()}\n\n${label}: ${sources.map((entry) => `\`${entry}\``).join(', ')}`
}
