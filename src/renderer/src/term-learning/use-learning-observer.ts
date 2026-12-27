import { useEffect, useState } from 'react'
import { learningSignals, observerSettings, privateText } from '@shared/learning-observer'
import type { ToolBlock } from '../agent/types'
import { SETTINGS_CHANGED_EVENT } from '../lib/keyboard-shortcut-settings'
import { claimRecentCompletion, useComposerPredictionTurn } from '../store/composer-prediction-turns'
import { learningSession } from './learning-preference'
import { eligibleDelivery, type LearningTip } from './learning-tips'
import { normalizePhrase, readBook, validTerm } from './term-book'
import { buildTermIndex, contains } from './term-recall'

// Inspect only added patch lines locally. No paths, snippets, quantities or logs in the payload.
export function changeSignals(changes: ToolBlock[]): string[] {
  const added = changes.slice(0, 8).filter(row => row.status === 'success')
    .flatMap(row => row.detail?.slice(0, 16000).split('\n').filter(line => /^\+[^+]/.test(line)) ?? [])
    .join('\n').replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()
  return learningSignals.filter(key => added.includes(key.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase())).slice(0, 6)
}

const results = new Map<string, LearningTip>()
export function useLearningObserver(threadId: string, turnId: string, root: string, session: string,
  request: string, answer: string, signals: string, delivered: boolean): LearningTip | null {
  const completion = useComposerPredictionTurn(threadId)
  const key = JSON.stringify([session, root, threadId, turnId])
  const [tip, setTip] = useState(() => results.get(key) ?? null)
  useEffect(() => {
    const bridge = window.kunGui?.learningObserver
    if (!bridge || !turnId || completion !== turnId || session === 'initial' || results.has(key)) return
    let stopped = false
    let running = ''
    const stop = (): void => {
      stopped = true
      if (running) void bridge.cancel(running).catch(() => undefined)
      running = ''
    }
    const run = async (): Promise<void> => {
      if (stopped || !claimRecentCompletion(threadId, turnId) || learningSession() !== session) return
      if (request.length < 5 || request.length > 800 || answer.length > 1200 ||
          !eligibleDelivery(request, answer, delivered) || privateText(request) || privateText(answer) ||
          (!signals && answer.length < 9) || /[?？]$/.test(request)) return
      const book = readBook(root)
      if (buildTermIndex(book)(request) || book.some(row => contains(normalizePhrase(request), row.term))) return
      const settings = await window.kunGui.getSettings()
      const expected = observerSettings(settings?.agents?.kun?.learningObserver)
      if (stopped || expected.session !== session || learningSession() !== session) return
      running = crypto.randomUUID()
      const result = await bridge.observe({ requestId: running, expected, request, answer, signals: signals ? signals.split('|') : [] })
      running = ''
      if (stopped || !result || learningSession() !== session) return
      const lesson = { ...result, aliases: [result.phrase], contexts: [result.subject], observer: true }
      if (!validTerm(lesson) || readBook(root).some(row => normalizePhrase(row.term) === normalizePhrase(lesson.term))) return
      results.set(key, lesson)
      if (results.size > 32) results.delete(results.keys().next().value!)
      setTip(lesson)
    }
    const timer = window.setTimeout(() => { void run().catch(() => undefined) }, 350)
    window.addEventListener(SETTINGS_CHANGED_EVENT, stop)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener(SETTINGS_CHANGED_EVENT, stop)
      stop()
    }
  }, [key, threadId, turnId, completion, root, session, request, answer, signals, delivered])
  return tip
}
