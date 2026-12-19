import { describe, expect, it } from 'vitest'
import { PATTERN_BODY_BUDGET } from './compile'
import { extensionCases, pilotCases } from './fixtures/pattern-match-cases'
import { patternCatalog, selectPatterns, skipPatternBrief } from './index'

const quotaBrief = pilotCases[0].brief
const reviewWithEvidence = 'Design a handoff review panel to approve delivery. Show evidence for the tool run, including truncated results.'

describe('frozen pilot brief comparison', () => {
  it('contains 16 positive briefs equally split across the pilot cards and eight negatives', () => {
    expect(pilotCases).toHaveLength(24)
    for (const id of ['source-quota', 'run-evidence', 'review-decision', 'artifact-disclosure']) {
      expect(pilotCases.filter((sample) => sample.expected === id)).toHaveLength(4)
    }
    expect(pilotCases.filter((sample) => sample.expected === undefined)).toHaveLength(8)
  })

  it.each(pilotCases)('$id compares auto and off on identical input', ({ brief, expected }) => {
    const selected = selectPatterns(brief, { mode: 'auto' })
    if (expected) {
      expect(selected?.cards[0].id).toBe(expected)
      expect(selected?.cards.reduce((sum, card) => sum + card.body.length, 0)).toBeLessThanOrEqual(PATTERN_BODY_BUDGET)
    } else {
      expect(selected).toBeUndefined()
    }
    expect(selectPatterns(brief, { mode: 'off' })).toBeUndefined()
  })
})

describe('M4 extensions', () => {
  it.each(extensionCases)('$id requires a relevant positive request', ({ id, positive }) => {
    expect(selectPatterns(positive)?.cards.map((card) => card.id)).toEqual([id])
  })

  it.each(extensionCases)('$id respects explicitly contrary requirements', ({ id, negative }) => {
    expect(selectPatterns(negative)).toBeUndefined()
    expect(selectPatterns(negative, { mode: 'manual', ids: [id] })).toBeUndefined()
  })

  it('disambiguates English and overlapping chart card briefs without misapplying to read-only or cosmetic edits', () => {
    expect(selectPatterns('Design a cash flow area chart to compare revenue delta across periods with brush range selection')?.cards.map((c) => c.id))
      .toEqual(['metric-trend-chart'])
    expect(selectPatterns('Design a category breakdown stacked bar chart showing share percentages and legend totals')?.cards.map((c) => c.id))
      .toEqual(['breakdown-composition-chart'])
    expect(selectPatterns('设计资产配置堆叠柱状图，拆解各分类占比并支持点击聚焦图例')?.cards.map((c) => c.id))
      .toEqual(['breakdown-composition-chart'])
    expect(selectPatterns('Redesign the sales target chart to track attainment pacing and remaining threshold')?.cards.map((c) => c.id))
      .toEqual(['target-progress-chart'])
    expect(selectPatterns('做一个只读的趋势统计图，展示上期差值')).toBeUndefined()
    expect(selectPatterns('只把趋势面积图的蓝色改成绿色')).toBeUndefined()
  })
})

describe('pattern selection restrictions', () => {
  it.each([
    '', '  ', '只将模型选择器的额度图标换成线性风格', '仅改蓝色背景',
    '换颜色，其他不变', '换图标即可', 'Change the wording in the provider dropdown about quota',
    'Only swap the quota icon in the provider dropdown', 'Only export SVG: provider dropdown with quota',
    '交付一张图片稿：重做模型来源选择器，显示额度', '只查看当前额度选择器，不改现有设计'
  ])('treats %j as out of scope even in manual mode', (brief) => {
    expect(skipPatternBrief(brief)).toBe(true)
    expect(selectPatterns(brief, { mode: 'manual', ids: ['source-quota'] })).toBeUndefined()
  })

  it('does not skip ordinary continuation, structural redesign, or a structural change with a cosmetic request', () => {
    expect(skipPatternBrief('继续沿用当前方向')).toBe(false)
    expect(skipPatternBrief('仅调整选区内模型来源切换交互并区分额度状态')).toBe(false)
    expect(skipPatternBrief('改颜色，并新增状态筛选，订单列表需要日期条件')).toBe(false)
  })

  it('uses whole-word English aliases and normalizes full-width and case variants', () => {
    expect(selectPatterns('Show balance in a providerless dropdown')).toBeUndefined()
    expect(selectPatterns('Update the ＰＲＯＶＩＤＥＲ dropdown to show QUOTA')?.cards[0].id).toBe('source-quota')
  })

  it('ignores quoted or fenced source text, HTML content, and HTML comments', () => {
    const context = `Continue checkout work.\n> ${quotaBrief}\n\n\`\`\`html\n${quotaBrief}\n\`\`\`\n<div>${quotaBrief}</div>\n<!-- ${quotaBrief} -->`
    expect(selectPatterns(context)).toBeUndefined()
  })

  it('filters disallowed and unknown IDs, deduplicates requested IDs and does not auto-fallback from manual', () => {
    expect(selectPatterns(quotaBrief, { mode: 'auto', excludedIds: ['source-quota'] })).toBeUndefined()
    expect(selectPatterns(quotaBrief, { mode: 'manual', ids: ['unknown'] })).toBeUndefined()
    expect(selectPatterns(quotaBrief, { mode: 'manual' })).toBeUndefined()
    expect(selectPatterns(quotaBrief, { mode: 'manual', ids: ['source-quota'], excludedIds: ['source-quota'] })).toBeUndefined()
    const forced = selectPatterns('继续设计当前界面', { mode: 'manual', ids: ['unknown', 'source-quota', 'source-quota', 'order-filter'] })
    expect(forced?.cards.map((card) => card.id)).toEqual(['source-quota'])
  })

  it('keeps the decision primary when there is an explicit compatible evidence request', () => {
    const snapshot = selectPatterns(reviewWithEvidence)
    expect(snapshot?.cards.map((card) => card.id)).toEqual(['review-decision', 'run-evidence'])
    expect(snapshot?.cards[1].body).toContain('不再增加摘要、过程入口或操作组')
    expect(snapshot?.cards[1].body).not.toContain('部位：')
    expect(selectPatterns(reviewWithEvidence, { mode: 'auto', excludedIds: ['run-evidence'] })?.cards.map((card) => card.id)).toEqual(['review-decision'])
  })

  it('allows the same primary/auxiliary pairing in manual mode and retains requested priority', () => {
    const brief = '继续完善当前稿'
    expect(selectPatterns(brief, { mode: 'manual', ids: ['review-decision', 'run-evidence', 'local-hero'] })?.cards.map((card) => card.id)).toEqual(['review-decision', 'run-evidence'])
    expect(selectPatterns(brief, { mode: 'manual', ids: ['run-evidence', 'review-decision'] })?.cards.map((card) => card.id)).toEqual(['run-evidence'])
  })

  it('does not choose between equally specific incompatible requests', () => {
    // 供应商(3) + 切换(2) + 额度(2); 附件(2) + 展开(2) + 缩略图(3).
    expect(selectPatterns('供应商切换显示额度；附件展开可见缩略图')).toBeUndefined()
  })

  it('snapshots only local catalog content, with deterministic hash and independent arrays', () => {
    const initial = selectPatterns(quotaBrief)
    const withMarker = selectPatterns(`${quotaBrief} sentinel.example 137分钟`)
    expect(initial?.version).toBe(1)
    expect(initial?.scope).toBe('html')
    expect(initial?.hash).toMatch(/^[0-9a-f]{8}$/)
    expect(withMarker).toEqual(initial)
    expect(selectPatterns(quotaBrief, { mode: 'manual', ids: ['source-quota'] })?.hash).not.toBe(initial?.hash)
    initial?.cards[0].checks.push('new-check')
    initial?.cards[0].states.splice(0)
    expect(selectPatterns(quotaBrief)).toEqual(withMarker)
  })

  it('publishes uniquely identified, attributed and maintained local cards', () => {
    expect(patternCatalog).toHaveLength(17)
    expect(new Set(patternCatalog.map(({ id }) => id)).size).toBe(patternCatalog.length)
    for (const card of patternCatalog) {
      expect(card.id).toMatch(/^[a-z]+(?:-[a-z]+)*$/)
      expect(card.name).toMatch(/\p{Script=Han}/u)
      expect(card.example).toMatch(/\p{Script=Han}/u)
      expect(card.counterexample).toMatch(/\p{Script=Han}/u)
      expect(card.revision).toBeGreaterThan(0)
      expect(card.reference.source && card.reference.license && card.maintainer).not.toBe('')
      expect(new Set(card.states).size).toBe(card.states.length)
      expect(new Set(card.checks).size).toBe(card.checks.length)
      expect(selectPatterns('继续设计', { mode: 'manual', ids: [card.id] })?.cards[0].body.length).toBeLessThanOrEqual(PATTERN_BODY_BUDGET)
    }
  })
})
