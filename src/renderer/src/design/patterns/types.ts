export type PatternChoice = {
  mode: 'auto' | 'manual' | 'off'
  ids?: string[]
  excludedIds?: string[]
}

export type PatternSnapshot = {
  version: 1
  mode: 'auto' | 'manual'
  scope: 'html'
  hash: string
  cards: Array<{
    id: string
    revision: number
    body: string
    checks: string[]
    states: string[]
    reason: string
  }>
}

export type PatternCard = Readonly<{
  id: string
  name: string
  example: string
  counterexample: string
  revision: number
  matches: Readonly<{
    object: readonly string[]
    intent: readonly string[]
    qualifier: readonly string[]
    excludes?: readonly string[]
  }>
  slots: readonly string[]
  variants: readonly string[]
  states: readonly string[]
  rules: readonly string[]
  checks: readonly string[]
  assistantIds?: readonly string[]
  assistantNote?: string
  reference: Readonly<{
    source: string
    usage: 'pattern-only' | 'original'
    license: string
  }>
  maintainer: string
}>
