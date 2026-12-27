import { useMemo, useSyncExternalStore } from 'react'
import { workspaceRootScopeKey } from '../lib/workspace-path'
import { learningSession } from './learning-preference'

export type TermFields = { term: string; aliases: string[]; contexts: string[] }
export type BookEntry = TermFields & { revision: string; automatic: boolean }
const prefix = 'kun.termBook.v1:'
const eventName = 'kun:term-book-changed'
const keyFor = (root: string): string => prefix + workspaceRootScopeKey(root)

export function normalizePhrase(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
}

export function splitPhrases(text: string): string[] {
  return [...new Set(text.split(/[,，、;；\n]/).map(part => part.trim()).filter(Boolean))]
}

function validPhrase(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length >= 2 && value.length <= 48 &&
    !/[\p{Cc}\p{Cf}<>]/u.test(value) && /[\p{L}]/u.test(value)
}

function validList(list: unknown): list is string[] {
  return Array.isArray(list) && list.length > 0 && list.length <= 12 && list.every(validPhrase)
}

export function validTerm(entry: TermFields): boolean {
  return validPhrase(entry.term) && validList(entry.aliases) && validList(entry.contexts)
}

function parse(raw: string | null): BookEntry[] {
  const data = JSON.parse(raw ?? '[]')
  if (!Array.isArray(data) || !data.every(item => item && validTerm(item) &&
    typeof item.revision === 'string' && typeof item.automatic === 'boolean')) {
    throw new Error('Invalid glossary data')
  }
  return data
}

function readRaw(root: string): string | null {
  try {
    return root ? localStorage.getItem(keyFor(root)) : null
  } catch {
    return null
  }
}

function entries(raw: string | null): BookEntry[] {
  try { return parse(raw) } catch { return [] }
}

export function readBook(root: string): BookEntry[] {
  return entries(readRaw(root))
}

export function useTermBook(root: string): BookEntry[] {
  const subscribe = useMemo(() => (listener: () => void) => {
    if (!root || typeof window === 'undefined') return () => {}
    const sync = (event: StorageEvent): void => {
      if (event.key === null || event.key === keyFor(root)) listener()
    }
    window.addEventListener('storage', sync)
    window.addEventListener(eventName, listener)
    return () => {
      window.removeEventListener('storage', sync)
      window.removeEventListener(eventName, listener)
    }
  }, [root])
  const raw = useSyncExternalStore(subscribe, () => readRaw(root), () => null)
  return useMemo(() => entries(raw), [raw])
}

/** Re-read before writes; never overwrite a damaged book or a concurrent edit. */
export function updateTerm(root: string, prior: BookEntry | null, next: TermFields | null, automatic = false): boolean {
  if (!workspaceRootScopeKey(root) || (next && !validTerm(next))) return false
  try {
    const key = keyFor(root)
    const current = parse(localStorage.getItem(key))
    if (prior && !current.some(row => row.revision === prior.revision)) return false
    const others = current.filter(row => row.revision !== prior?.revision)
    if (next) {
      if (others.some(row => normalizePhrase(row.term) === normalizePhrase(next.term))) return false
      others.unshift({
        term: next.term, aliases: next.aliases, contexts: next.contexts,
        revision: crypto.randomUUID(), automatic: automatic && Boolean(learningSession())
      })
    }
    localStorage.setItem(key, JSON.stringify(others))
  } catch {
    return false
  }
  window.dispatchEvent(new Event(eventName))
  return true
}
