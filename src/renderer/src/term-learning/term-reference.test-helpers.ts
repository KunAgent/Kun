import { vi } from 'vitest'
import type { TermReference } from './term-reference'

/** Simulate persisted data in the Node store tests, without replacing window.kunGui. */
export function stubTermReference(root: string) {
  const text = '按钮再圆一点'
  const reference: TermReference = { session: 'initial', revision: 'r1', automatic: true }
  const book = JSON.stringify([{ term: '圆角半径', aliases: ['再圆一点'], contexts: ['按钮'], revision: 'r1', automatic: true }])
  let off = false
  vi.stubGlobal('localStorage', { getItem: (key: string) => {
    if (key === 'kun.termLearning.v1' && off) return 'off'
    return key === `kun.termBook.v1:${root}` ? book : null
  } })
  return { text, reference, disable: () => { off = true } }
}
