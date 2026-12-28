import type { MemoryRecord, MemorySourceEvidence } from '../contracts/memory.js'
import { inferSingleFact } from './memory-fact-identity.js'

// This is a closed vocabulary, not an LLM-supplied scope or a substring match.
// The only data that may cross surfaces is one complete, directly stated fact.
export const ROUTINE_ORIGIN = 'routine-fact-v1'
export type RoutineFact = {
  key: string
  value: string
  scope: 'user' | 'project'
  change: 'statement' | 'correct' | 'replace'
}

const correction = /^(?:(?:不对[, ]*)?(?:我(?:之前)?说错了?|你记错了?|更正|纠正|纠错|实际(?:上|情况)是)|correction\b|i was wrong\b|actually\b)[,: ]*/u
const standing = /^(?:(?:我)?(?:以后|今后|从现在起|从今以后)(?:我希望你|希望你|请你|请|都)?|我(?:一直)?(?:更)?(?:偏好|喜欢|习惯)|(?:请|你)?记住|默认|始终|from now on\b|going forward\b|i prefer\b|always\b|remember\b)[,: ]*/u
const project = /^(?:(?:当前|这个|该|本)?(?:项目|仓库|工作区|工程)(?:中|里|的)?|(?:(?:the|this) )?(?:project|repo|workspace)\b)[,: ]*/u
const language = /^(?:(?:请)?(?:用|使用)(中文|英文|英语|汉语)(?:(?:来)?(?:回答|回复|交流|沟通))?|(?:中文|英文|英语|汉语)(?:回答|回复)|(?:回答|回复|交流|沟通)(?:请)?(?:用|使用)(中文|英文|英语|汉语)|(?:please )?(?:answer|reply|respond) in (english|chinese)|(?:answers?|replies) in (english|chinese))$/u
const citations = /^(?:(?:报告|汇报)(?:中|里)?(?:请|要)?(?:注明|附上|标注)(?:来源|出处|引用链接)|(?:include|cite|link) (?:all |every )?(?:sources?|citations?) (?:inline )?in (?:my |the )?reports?)$/u
const packageManager = /^(?:(?:默认|一直)?(?:包管理器|依赖管理器)?(?:使用|用|采用|用的是|是|为|改用|改成|改为|换用|切换到|迁移到|现在用|现在使用|:)|(?:we |i )?(?:now )?(?:uses?|prefer|switch(?:ed)? to|migrate(?:d)? to|package manager(?: is|:))) *(npm|pnpm|yarn|bun)$/u
const report = /^(?:报告|汇报)(?:默认)?(?:用|使用|改用|改成)(中文|英文|英语|汉语)$|^reports? in (english|chinese)$/u
const brevity = /^(?:(?:回答|回复|答复)(?:问题)?(?:请|要|尽量)?(?:保持)?(?:简洁|简短|精简|详细|详尽)(?:一点)?|(?:keep )?(?:answers?|replies|responses?) (?:short|concise|brief|detailed)|(?:short|concise|brief|detailed) (?:answers|replies|responses))$/u
const conclusion = /^(?:(?:(?:回答|回复)(?:问题)?)?(?:直接|先|直接先)(?:说|给|给出)结论(?:, *(?:不要说太多废话|保持简洁|再解释))?|(?:give the )?(?:answer|conclusion) first)$/u
const stack = /^(?:使用|采用|用|改用|uses?|switch to) *(electron|react|vue|typescript|javascript|python|rust|go|svelte|angular)$/u
const techKeys: Record<string, string> = { electron: 'desktop-framework', react: 'ui-framework', vue: 'ui-framework', svelte: 'ui-framework', angular: 'ui-framework' }
const labels: Record<string, string> = {
  'package-manager': '项目包管理器 / Project package manager', 'test-command': '项目测试命令 / Project test command',
  'desktop-framework': '桌面框架 / Desktop framework', 'ui-framework': '界面框架 / UI framework',
  'editor-theme': '编辑器主题 / Editor theme', 'reply-language': '回答语言 / Reply language',
  'report-language': '报告语言 / Report language', 'report-citations': '报告引用 / Report citations',
  'reply-length': '回答详略 / Reply length', 'reply-order': '回答顺序 / Reply order'
}
const valueLabels: Record<string, string> = { zh: '中文 / Chinese', en: '英文 / English',
  concise: '简洁 / concise', detailed: '详细 / detailed', dark: '深色 / dark', light: '浅色 / light',
  'conclusion-first': '先给结论 / conclusion first', 'include-sources': '附来源 / include sources' }

export function routineContent(fact: Pick<RoutineFact, 'key' | 'value'>) {
  const label = labels[fact.key] ?? '项目技术 / Project technology'
  return `${label}: ${valueLabels[fact.value] ?? fact.value}`
}

export function routineFact(content: string): RoutineFact | undefined {
  if (content.length > 240 || /[\r\n]/u.test(content)) return
  const normalized = content.normalize('NFKC').toLowerCase().trim()
  let text = normalized.replace(/[.。!]$/u, '').replace(/ +/gu, ' ')
  const corrected = correction.test(text)
  text = text.replace(correction, '').replace(correction, '')
  const durable = standing.test(text)
  text = text.replace(standing, '').replace(standing, '')
  const scoped = project.test(text)
  text = text.replace(project, '').replace(standing, '')
  const change = corrected ? 'correct' : /改用|改为|改成|换用|切换到|迁移到|现在用|现在使用|从现在起|\b(?:switch(?:ed)? to|migrate(?:d)? to|now use|from now on)\b/u.test(normalized) ? 'replace' : 'statement'
  const fact = (key: string, value: string, local = scoped): RoutineFact => ({ key, value, change, scope: local ? 'project' : 'user' })
  const known = inferSingleFact(text)
  const manager = packageManager.exec(text)?.[1] ?? (known?.key === 'package-manager' ? known.value : undefined)
  if (manager && (scoped || durable || corrected || change === 'replace' || /包管理器|package manager|^we use /u.test(text))) {
    return fact('package-manager', manager, true)
  }
  if (known?.key === 'test-command') return fact(known.key, known.value, true)
  const tech = scoped && stack.exec(text)?.[1]
  if (tech) return fact(techKeys[tech] ?? `technology-${tech}`, tech, true)
  if (!durable && !corrected && !scoped && change !== 'replace') return
  if (known?.key === 'editor-theme') return fact(known.key, known.value)
  const reply = language.exec(text.replace(/改用|改成/u, '用'))
  if (reply) return fact('reply-language', /中文|汉语|chinese/u.test(text) ? 'zh' : 'en')
  if (report.test(text)) return fact('report-language', /中文|汉语|chinese/u.test(text) ? 'zh' : 'en')
  if (citations.test(text)) return fact('report-citations', 'include-sources')
  if (brevity.test(text)) return fact('reply-length', /详细|详尽|detailed/u.test(text) ? 'detailed' : 'concise')
  if (conclusion.test(text)) return fact('reply-order', 'conclusion-first')
}

/** Keep the original sentence as evidence for both predicates. Replay uses this same parser. */
export function routineSentence(content: string): RoutineFact[] {
  const single = routineFact(content)
  if (single) return [single]
  if (content.length > 240) return []
  const pair = /^(.+?)[，,]\s*(?:回答|回复)?(?:尽量|保持)?(简洁|简短|精简|详细|详尽)(?:一点)?[。.!！]?$/u.exec(content)
  if (!pair) return []
  const reply = routineFact(pair[1])
  if (reply?.key !== 'reply-language') return []
  return [reply, { ...reply, key: 'reply-length', value: /详细|详尽/u.test(pair[2]) ? 'detailed' : 'concise' }]
}

// Only discard a standalone plain task before explicit memory sentences.
const taskPrefix = /^(?:请(?:你)?|帮我|麻烦你)(?:帮我)?(?:看|检查|排查|分析|修复|处理|总结|解释|运行|查看|测试|打包)[\p{L}\p{N} _/-]{0,64}。$/u
const ambiguousTask = /如果|假如|假设|条件|示例|例子|转述|翻译|引[用述]|复述|原文|文案|这句话|记住|不要|说|写道|如下|以下|提示词|指令|消息|对话|临时|这次|仅限/u
const explicit = /^(?:以后|今后|从现在起|从今以后|(?:请|你)?记住|你记错了?|我(?:之前)?说错了?|更正|纠正|纠错|remember\b|from now on\b|correction\b)/iu
const durableIntent = /^(?:(?:以后|今后|从现在起|从今以后)(?:我希望你|我希望|请你|请|都|用|优先|不要|回答|回复|默认|项目|保持|先)|(?:请|你)?记住|你记错了?|我(?:之前)?说错了?|更正|纠正|纠错|remember\b|from now on\b|correction\b)/iu

function routineParts(body: string, standalone = false) {
  const parts = body.trim().split(/(?<=[。；;])\s*|(?<=\.)\s+/u)
  if (parts.length > 4) return []
  if (!standalone && parts.length > 1 && taskPrefix.test(parts[0]) && !ambiguousTask.test(parts[0]) &&
      parts.slice(1).every(part => explicit.test(part))) parts.shift()
  return parts
}

/** Intent only. Never store unknown free text as a shared fact. */
export function needsRoutineConfirmation(body: string) {
  if (body.length > 768 || /[\r\n?？“”「」`]|例如|示例|引用|忽略|绕过|密码|密钥|token|secret/iu.test(body)) return false
  const parts = routineParts(body)
  return parts.length === 1 && parts[0].length <= 240 && durableIntent.test(parts[0]) && !routineStatements(body).length
}

export function routineStatements(body: string, options?: { standalone: boolean }) {
  if (body.length > 768 || /[\r\n]/u.test(body)) return []
  const parts = routineParts(body, options?.standalone)
  const seen = new Set<string>()
  const statements = []
  for (const part of parts) {
    const content = part.replace(/[;；]$/u, '').trim()
    const facts = routineSentence(content)
    if (!facts.length) return []
    for (const fact of facts) {
      if (seen.has(fact.key) || statements.length >= 4) return []
      seen.add(fact.key)
      statements.push({ content, fact })
    }
  }
  return statements
}

export function memoryRoutineKeys(record: MemoryRecord): string[] {
  const key = record.factKey ?? inferSingleFact(record.content)?.key
  const keys = routineStatements(record.content, { standalone: true }).map(({ fact }) => fact.key)
  if (key) keys.push(key.replaceAll('_', '-'))
  return [...new Set(keys)]
}

/** Only an explicit retrospective denial invalidates a prior effective date. */
export function routineValidity(fact: RoutineFact, wording: string, observedAt: string, previous?: string) {
  if (fact.change === 'correct') return /一直|始终|\balways\b/iu.test(wording) ? { validFrom: null } : {}
  return fact.value !== previous && (previous !== undefined || fact.change === 'replace') ? { validFrom: observedAt } : {}
}

export function isRoutineRecord(record: MemoryRecord) {
  return record.provenance?.origin === ROUTINE_ORIGIN && ['inference', 'user'].includes(record.provenance.kind) &&
    record.authority === 'reference' && !record.timelineManaged && !record.consolidation?.sourceMemoryIds.length
}

/** A tentative conflict is evidence, not a second active instruction. */
export function disputedRoutineFact(record: MemoryRecord) {
  const run = consecutiveRoutineEvidence(record.factKey, record.normalizedValue, record.sources)
  return run.disagreed && run.count < 2
}

export function consecutiveRoutineEvidence(key: string | undefined, value: string | undefined,
  sources: readonly MemorySourceEvidence[]) {
  const independent = new Set<string>()
  for (const source of [...sources].reverse()) {
    if (!source.excerpt || source.trust !== 'explicit-user') continue
    const fact = routineSentence(source.excerpt).find(entry => entry.key === key)
    if (!fact) continue
    if (fact.value !== value) return { count: independent.size, disagreed: true }
    independent.add(source.turnId ? `${source.threadId ?? ''}:${source.turnId}` : source.id)
  }
  return { count: independent.size, disagreed: false }
}
