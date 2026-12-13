import { designPatternHash } from '../../../../../kun/src/contracts/design-pattern-hash'
import type { PatternCard, PatternSnapshot } from './types'

export const PATTERN_BODY_BUDGET = 1500

const limits = '项目主题、用户约束和原稿选区优先；只覆盖指定范围和画板，不添加未请求的结构、交互、数据能力或权限。沿用项目图标；普通文字对比度至少 4.5:1。'

function cardBody(card: PatternCard, auxiliary: boolean, includeExample: boolean): string {
  return [
    card.name,
    auxiliary ? card.assistantNote : limits,
    ...(auxiliary ? [] : [`部位：${card.slots.join('、')}`, `适配：${card.variants.join('；')}`]),
    `状态：${card.states.join('、')}`,
    ...card.rules.map((rule) => `- ${rule}`),
    ...(includeExample ? [`示例（仅说明，不是产品参数）：${card.example}`] : [])
  ].filter(Boolean).join('\n')
}

export function compilePatterns(
  mode: PatternSnapshot['mode'],
  primary: PatternCard,
  auxiliary?: PatternCard
): PatternSnapshot | undefined {
  function compileCard(card: PatternCard, isAuxiliary: boolean, includeExample: boolean) {
    return {
      id: card.id,
      revision: card.revision,
      body: cardBody(card, isAuxiliary, includeExample),
      checks: [...card.checks],
      states: [...card.states],
      reason: isAuxiliary ? `与「${primary.name}」兼容，仅补充证据区。`
        : mode === 'manual' ? '由用户指定。'
          : `任务同时命中「${card.name}」的对象、操作和限定条件。`
    }
  }

  const cards = [compileCard(primary, false, true)]
  if (auxiliary?.assistantNote && primary.assistantIds?.includes(auxiliary.id)) {
    cards.push(compileCard(auxiliary, true, false))
  }
  if (cards.reduce((sum, card) => sum + card.body.length, 0) > PATTERN_BODY_BUDGET) {
    cards.splice(1)
    if (cards[0].body.length > PATTERN_BODY_BUDGET) {
      cards[0] = compileCard(primary, false, false)
      if (cards[0].body.length > PATTERN_BODY_BUDGET) return undefined
    }
  }

  const payload = { version: 1, mode, scope: 'html', cards } as const
  return { ...payload, hash: designPatternHash(payload) }
}
