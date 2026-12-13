import { describe, expect, it } from 'vitest'
import { selectPatterns } from '../patterns'
import { buildDesignTurnPrompt } from './entry'
import { allocatePatternStates } from './pattern'

const snapshot = selectPatterns('模型来源选择器和额度')!
const base = {
  target: 'html', mode: 'text', text: '重设计交互', workspaceRoot: '/workspace', artifactRelativePath: 'v1.html'
} as const

describe('locked pattern prompt', () => {
  it('keeps the original body exactly once on a single board and uses no catalog on restore', () => {
    const patternSnapshot = structuredClone(snapshot)
    patternSnapshot.cards[0].body = 'Archived revision'
    const text = buildDesignTurnPrompt({ ...base, designContext: { patternSnapshot } })
    expect(text.split('Archived revision')).toHaveLength(2)
    expect(text).toContain('interactive branches or design notes')
    expect(text).not.toContain(snapshot.cards[0].body)
  })

  it.each(['只改图标', '仅调整颜色', 'Only change the copy'])('leaves the entire prompt unchanged for %s', (text) => {
    const options = { ...base, text, basePath: 'v0.html' }
    expect(buildDesignTurnPrompt({ ...options, designContext: { patternSnapshot: snapshot } }))
      .toBe(buildDesignTurnPrompt(options))
  })

  it('allocates every state once for incomplete plans, including a single fallback page', () => {
    const page = { title: 'Main', brief: 'Main view' }
    const states = snapshot.cards[0].states
    expect(allocatePatternStates(snapshot, [page])).toEqual([states])
    const assigned = allocatePatternStates(snapshot, [page, page])
    expect(assigned.every((group) => group.length)).toBe(true)
    expect(assigned.flat().sort()).toEqual([...states].sort())
    const claim = { ...page, states: ['fresh'] }
    const duplicate = allocatePatternStates(snapshot, [claim, claim])
    expect(duplicate[1]).toEqual([])
  })
})
