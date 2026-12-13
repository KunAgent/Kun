import { patternCatalog } from './catalog'
import { compilePatterns } from './compile'
import type { PatternCard, PatternChoice, PatternSnapshot } from './types'

function normalize(brief: string): string {
  return brief.normalize('NFKC').toLowerCase()
    .replace(/```[^]*?(?:```|$)|~~~[^]*?(?:~~~|$)/g, ' ')
    .replace(/^\s*>[^\n]*$/gm, ' ')
    .replace(/<!--[^]*?(?:-->|$)|<([a-z][\w-]*)\b[^>]*>[^]*?<\/\1\s*>|<[^>]*>/gi, ' ')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/\bhttps?:\/\/[^\s)]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const nonHtml = /(?:出|生成|输出|交付|画|制作|导出)(?:一张|一个|一份|为|成)?\s*(?:图片稿|图片|纯\s*svg|svg(?:\s*(?:文件|稿|图(?!标))|\b(?!\s*(?:图标|icons?)))|excalidraw|自由画布)|(?:只要|仅需|只需|只输出|仅输出)\s*(?:纯\s*)?(?:svg|图片(?:稿)?|excalidraw|自由画布)|\b(?:generate|output|deliver|export|draw|make|create)\s+(?:(?:only|just|an?|the|pure|standalone)\s+)*(?:svg(?![ -]icons?\b)|image(?:\s+mockups?)?|excalidraw|freeform canvas)\b|\b(?:image[- ]only mockup|pure svg|svg only|excalidraw only|no html|not html)\b|不要\s*html/
const readOnly = /(?:只读|静态)(?:的)?(?:额度|订单|销量|余额)?(?:统计图|报表)|(?:只|仅)(?:需|要)?(?:读取|检查|审阅|分析|查看)(?:原稿|现有|当前|界面|页面|设计|布局)|(?:不|不要)(?:新增|增加|改动|修改)(?:任何)?(?:结构或交互|结构和交互|布局和交互)|\b(?:read-only (?:report|chart)|static (?:report|chart)|no (?:design|layout or interaction) changes|(?:inspect|review|audit) only|do not modify (?:the )?(?:design|layout or interaction))\b/
const cosmeticOnly = /(?:只|仅)(?:需|要)?(?:改|换|调|调整|修改|更新)(?:成|为)?(?:红|橙|黄|绿|蓝|紫|黑|白|灰)色|(?:只|仅)(?:需|要)?(?:将|把)[^。；，,.!;]{1,40}(?:颜色|配色|文案|文字|图标|字号|字体|圆角|阴影|间距|边框)[^。；，,.!;]{0,5}(?:改|换|调|替换)|(?:只|仅)(?:需|要)?(?:改|换|调|调整|修改|更新|替换|更换|改动|处理)(?:一下|现有|原有|选中|该|这个|这块|其|的|一处|一个|一行|这段|该处|按钮|输入框|下拉框|背景|菜单|图标的|当前|\s){0,6}(?:色(?:彩|值|调)?|配色|颜色|文案|文字|词语|标题|标签|措辞|图标|字号|字体|圆角|阴影|间距|边框)|(?:颜色|配色|文案|图标|字号|字体|圆角|阴影|间距|边框)(?:不动其他|即可|就行|而已)|\b(?:(?:only|just) (?:change|replace|update|tweak|adjust|fix|edit|swap|revise)|(?:change|replace|update|tweak|adjust|fix|edit|swap|revise) only)\b[^.!?;。；！]{0,65}\b(?:colou?rs?|cop(?:y|ies)|wording|icons?|text|labels?|fonts?|type size|spacing|shadow|border radius)\b|\b(?:colou?r|copy|icon|wording|typography|spacing)[ -]only\b/
const cosmeticAction = /(?:^|[。；，、,.!;\s])(?:请|帮我|把)?(?:改|换|调|调整|修改|更新|替换|更换|重写)(?:一下|现有|原有|选中|该|这个|这块|其|的|一处|一个|一行|这段|当前|布局的|图标的|\s){0,6}(?:配色|颜色|色值|文案|文字|措辞|图标|字号|字体|圆角|阴影|间距|边框)|(?:把|将)[^。；，.!;]{0,45}(?:配色|颜色|文案|文字|图标|标题|标签|字号|字体|圆角|阴影|间距|边框)(?:改|换|调|替换)|\b(?:change|replace|update|tweak|adjust|fix|edit|swap|revise)\s+(?:(?:the|its|this|selected|current|button|background|heading|existing)\s+){0,5}(?:colou?rs?|copy|wording|icons?|text|labels?|fonts?|font size|spacing|shadow|border radius)\b/
const structuralAction = /(?:重新?设计|重做|新增|加入|增加|重构|恢复|实现)(?:布局|流程|结构|交互|逻辑|功能|控件|筛选|状态|菜单|下拉|工具栏|预览)|\b(?:add|redesign|rework|rebuild|implement|restore)[^.!?;]{0,45}\b(?:flow|layout|structure|interaction|behavior|controls?|filters?|states?|menus?|toolbars?)\b/
const unchanged = /(?:其它|其他|其余|结构|交互|布局)(?:都|完全|均)?(?:不变|不要动|不动|保持原样)|\b(?:nothing else|no other changes|unchanged layout|keep (?:the )?(?:layout|structure|behavior) unchanged)\b/

function shouldSkip(text: string): boolean {
  if (!text || nonHtml.test(text) || readOnly.test(text) || cosmeticOnly.test(text)) return true
  if (!cosmeticAction.test(text)) return false
  // A broader positive request is not the same as allowing scope creep in a cosmetic-only edit.
  return unchanged.test(text) || !structuralAction.test(text)
}

export function skipPatternBrief(brief: string): boolean {
  return shouldSkip(normalize(brief))
}

const englishTerms = new Map<string, RegExp>()

function includesTerm(text: string, term: string): boolean {
  if (!/^[a-z]/.test(term)) return text.includes(term)
  let matcher = englishTerms.get(term)
  if (!matcher) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    matcher = new RegExp(`\\b${escaped}\\b`)
    englishTerms.set(term, matcher)
  }
  return matcher.test(text)
}

function isExcluded(text: string, card: PatternCard): boolean {
  return card.matches.excludes?.some((term) => includesTerm(text, term)) ?? false
}

function matchScore(text: string, card: PatternCard): number {
  const groups = [card.matches.object, card.matches.intent, card.matches.qualifier]
  const specificity = groups.map((group) => Math.max(0, ...group.map((term) =>
    includesTerm(text, term) ? term.replace(/[^\p{L}\p{N}]/gu, '').length : 0
  )))
  // Require every group; prefer more specific aliases, not repeated mentions.
  return specificity.every(Boolean) ? specificity.reduce((sum, score) => sum + score, 0) : 0
}

function canAssist(primary: PatternCard, auxiliary: PatternCard): boolean {
  return primary.assistantIds?.includes(auxiliary.id) === true
}

export function selectPatterns(brief: string, choice: PatternChoice = { mode: 'auto' }): PatternSnapshot | undefined {
  const { mode } = choice
  if (mode !== 'auto' && mode !== 'manual') return undefined
  const text = normalize(brief)
  if (shouldSkip(text)) return undefined

  const available = patternCatalog.filter((card) => !choice.excludedIds?.includes(card.id) && !isExcluded(text, card))
  if (mode === 'manual') {
    const requested = [...new Set(choice.ids)].flatMap((id) => available.find((card) => card.id === id) ?? [])
    const primary = requested[0]
    if (!primary) return undefined
    return compilePatterns(mode, primary, requested.slice(1).find((card) => canAssist(primary, card)))
  }

  const candidates = available.map((card) => ({ card, score: matchScore(text, card) }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score)
  const best = candidates[0]
  if (!best) return undefined
  const tied = candidates.filter(({ score }) => score === best.score).map(({ card }) => card)
  const primary = tied.find((card) => tied.every((other) => other === card || canAssist(card, other)))
  if (!primary) return undefined

  // When explicitly matched, the decision governs evidence display, not the reverse.
  const governing = candidates.find(({ card }) => canAssist(card, primary))?.card ?? primary
  const auxiliary = candidates.find(({ card }) => canAssist(governing, card))?.card
  return compilePatterns(mode, governing, auxiliary)
}
