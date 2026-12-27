// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { learningSession, persistLearningPreference } from './learning-preference'
import { pickLearningTip } from './learning-tips'
import { readBook, updateTerm, type BookEntry } from './term-book'
import { buildTermIndex } from './term-recall'
import { draftReference, showDraftReference, withTermReference } from './term-reference'

const root = '/projects/ui'
const text = '把取消按钮再圆一点。'
const answer = '已调整取消按钮的圆角半径为 12px。'
const tip = pickLearningTip(text, answer)!
const radius: BookEntry = { ...tip, automatic: true, revision: 'radius' }

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('delivery evidence', () => {
  it('teaches only a single confirmed topic with a short explanation, not a guessed value', () => {
    expect(tip).toMatchObject({ term: '圆角半径', phrase: '再圆一点', subject: '按钮' })
    expect(tip.explanation).toContain('按钮')
    expect(tip.explanation).not.toContain('12px')
    expect(pickLearningTip('做一个好玩的跳跃游戏', '已经用白模搭好两组跳台。')?.term).toBe('白模')
    expect(pickLearningTip('Make the button a little rounder', 'Increased the corner radius.')?.term).toBe('Corner radius')
    expect(pickLearningTip('卡片里面太挤', '已增加卡片的内边距。')?.term).toBe('内边距')
  })

  it('abstains on questions, future work, errors, ambiguity and already professional requests', () => {
    expect(pickLearningTip(text, '已调整圆角，要确认一下吗？', true)).toBeNull()
    expect(pickLearningTip(text, '我会调整圆角。')).toBeNull()
    expect(pickLearningTip(text, '无法调整按钮圆角。', true)).toBeNull()
    expect(pickLearningTip(text, '已改好颜色。', true)).toBeNull()
    expect(pickLearningTip('按钮再圆一点，卡片里面太挤', '已调整圆角和内边距。')).toBeNull()
    expect(pickLearningTip('按钮再圆一点，增加圆角半径', answer)).toBeNull()
    expect(pickLearningTip('做个好玩的游戏', '已完成赛车白模。')).toBeNull()
  })
})

describe('local glossary retrieval', () => {
  const lookup = buildTermIndex([radius])
  it('recognizes a colloquial alias even without overlap with the term; a different clause is not strong', () => {
    expect(lookup(text)).toMatchObject({ entry: radius, alias: '再圆一点', strong: true })
    expect(lookup('取消按钮，再圆一点')).toMatchObject({ strong: false })
    expect(lookup('修改按钮颜色。文案再圆一点')).toBeNull()
    expect(lookup('修改按钮颜色\n文案再圆一点')).toBeNull()
    expect(lookup('取消按钮再圆一点。圆角半径大一些')).toBeNull()
    expect(buildTermIndex([radius, { ...radius, term: '胶囊形', revision: 'pill' }])(text)).toBeNull()
  })

  it.each(['这段文案再圆一点', '按钮别再圆一点了', '不要让按钮再圆一点', '按钮不必再圆一点',
    '按钮无需再圆一点', '/help 按钮再圆一点', '```按钮再圆一点```', 'https://example.test/按钮再圆一点',
    '好玩的游戏', '按钮', '再圆一点'])('rejects %s', query => {
    expect(lookup(query)).toBeNull()
  })

  it('allows only confirmation for approximate phrasing and protects word boundaries', () => {
    const similar = buildTermIndex([{ ...radius, aliases: ['四个角柔和一点'] }])
    expect(similar('按钮的四个角柔和一些')).toMatchObject({ strong: false })
    const english = buildTermIndex([{ ...radius, term: 'corner radius', aliases: ['rounder'], contexts: ['card'] }])
    expect(english('make the postcard rounder')).toBeNull()
    expect(english('make the card rounder')).toMatchObject({ strong: true })
    expect(english('do not make the card rounder')).toBeNull()
  })
})

describe('storage and consent at the point of sending', () => {
  it('keeps the book per project and prevents stale edits, duplicates and malformed records', () => {
    expect(updateTerm(root, null, tip)).toBe(true)
    expect(readBook('/projects/other')).toEqual([])
    const [saved] = readBook(`${root}/`)
    expect(saved.automatic).toBe(false)
    expect(saved).not.toHaveProperty('example')
    expect(saved).not.toHaveProperty('explanation')
    expect(updateTerm(root, null, tip)).toBe(false)
    expect(updateTerm(root, saved, { ...tip, term: '修改\n指令' })).toBe(false)
    expect(updateTerm(root, saved, saved, true)).toBe(true)
    expect(updateTerm(root, saved, null)).toBe(false)
    expect(readBook(root)).toHaveLength(1)
    expect(updateTerm(root, readBook(root)[0], null)).toBe(true)
    expect(readBook(root)).toHaveLength(0)
    const key = `kun.termBook.v1:${root}`
    localStorage.setItem(key, 'broken')
    expect(readBook(root)).toEqual([])
    expect(updateTerm(root, null, tip)).toBe(false)
    expect(localStorage.getItem(key)).toBe('broken')
  })

  it('binds the chip to the visible draft, thread and workspace, never an unrelated send', () => {
    updateTerm(root, null, tip)
    const [entry] = readBook(root)
    const reference = { revision: entry.revision, session: learningSession()!, automatic: false }
    const clear = showDraftReference({ root, threadId: 'chat', text, reference })
    try {
      expect(draftReference(root, 'chat', text)).toEqual({ termReference: reference })
      expect(draftReference(root, 'other', text)).toEqual({})
      expect(draftReference('/other', 'chat', text)).toEqual({})
      expect(draftReference(root, 'chat', '改成红色')).toEqual({})
      const prompt = withTermReference(text, reference, root, text)
      expect(prompt.startsWith(text)).toBe(true)
      expect(prompt).toContain('"possibleTerm":"圆角半径"')
      expect(prompt).not.toMatch(/12px|颜色不变|卡片/)
      expect(withTermReference(text, { ...reference, automatic: true }, root, text)).toBe(text)
      expect(withTermReference(text, reference, '/other', text)).toBe(text)
      expect(withTermReference(text, reference, root, '按钮别再圆一点')).toBe(text)
      updateTerm(root, entry, entry, true)
      expect(withTermReference(text, reference, root, text)).toBe(text)
    } finally { clear() }
    expect(draftReference(root, 'chat', text)).toEqual({})
  })

  it('does not even read the book once off or revive a queued authorization after re-enabling', () => {
    updateTerm(root, null, tip, true)
    const [entry] = readBook(root)
    const reference = { revision: entry.revision, session: learningSession()!, automatic: true }
    expect(withTermReference(text, reference, root, text)).toContain(entry.term)
    expect(withTermReference(text, reference, root, '按钮，再圆一点')).toBe(text)
    expect(persistLearningPreference(false)).toBe(true)
    const read = vi.spyOn(Storage.prototype, 'getItem')
    expect(withTermReference(text, reference, root, text)).toBe(text)
    expect(read).not.toHaveBeenCalledWith(`kun.termBook.v1:${root}`)
    expect(readBook(root)).toEqual([entry])
    expect(persistLearningPreference(true)).toBe(true)
    expect(withTermReference(text, reference, root, text)).toBe(text)
    expect(withTermReference(text, { ...reference, session: learningSession()! }, root, text)).toContain(entry.term)
  })
})
