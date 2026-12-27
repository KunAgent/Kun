import { useEffect, useState, type ReactNode } from 'react'
import { LanguageDescription, type Language } from '@codemirror/language'
import { Text } from '@codemirror/state'
import { classHighlighter, highlightTree } from '@lezer/highlight'
import type { TaskWorkspaceDiffFileResponse } from '@shared/task-workspace'
import type { PatchLine, ReviewRange } from './review-patch'

type Tokens = Map<number, ReviewRange[]>
type Syntax = { detail: TaskWorkspaceDiffFileResponse; old: Tokens; new: Tokens }

// Tokenize a bounded snapshot once. Slice the actual patch text, never inject highlighted HTML.
function tokenize(language: Language, source?: string): Tokens {
  const tokens: Tokens = new Map()
  if (!source || source.length > 160_000) return tokens
  const doc = Text.of(source.split(/\r?\n/))
  highlightTree(language.parser.parse(doc.toString()), classHighlighter, (from, to, className) => {
    while (from < to) {
      const line = doc.lineAt(from)
      const ranges = tokens.get(line.number) ?? []
      ranges.push({ from: from - line.from, to: Math.min(to, line.to) - line.from, className })
      tokens.set(line.number, ranges)
      from = line.to + 1
    }
  })
  return tokens
}

export function useReviewSyntax(detail: TaskWorkspaceDiffFileResponse): Syntax | undefined {
  const [syntax, setSyntax] = useState<Syntax>()
  useEffect(() => {
    if (!detail.oldText && !detail.newText) return
    let cancelled = false
    void import('@codemirror/language-data').then(async ({ languages }) => {
      const description = LanguageDescription.matchFilename(languages, detail.path)
      if (!description || cancelled) return
      const { language } = await description.load()
      if (!cancelled) setSyntax({ detail, old: tokenize(language, detail.oldText), new: tokenize(language, detail.newText) })
    }).catch(() => { /* Unknown grammars leave readable plain text. */ })
    return () => { cancelled = true }
  }, [detail])
  return syntax?.detail === detail ? syntax : undefined
}

export function lineContent(line: PatchLine, syntax?: Syntax): ReactNode {
  const tokens = line.newNo !== null ? syntax?.new.get(line.newNo) : syntax?.old.get(line.oldNo!)
  const ranges = [...(tokens ?? []), ...(line.changes ?? [])]
  if (!ranges.length || line.text.length > 2000) return line.text
  const points = new Set([0, line.text.length])
  for (const range of ranges) {
    points.add(Math.min(range.from, line.text.length))
    points.add(Math.min(range.to, line.text.length))
  }
  const bounds = [...points].sort((a, b) => a - b)
  const pieces: ReactNode[] = []
  let token = 0
  for (let i = 1; i < bounds.length; i++) {
    const from = bounds[i - 1]
    const piece = line.text.slice(from, bounds[i])
    while (tokens && token < tokens.length && tokens[token].to <= from) token++
    const current = tokens?.[token]
    const style = current && current.from <= from ? current.className : ''
    const marked = line.changes?.some((r) => r.from <= from && from < r.to)
    pieces.push(style || marked ? <span key={from} className={`${style}${marked ? ' rv-word' : ''}`}>{piece}</span> : piece)
  }
  return pieces
}
