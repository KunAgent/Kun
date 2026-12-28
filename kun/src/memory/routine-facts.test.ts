import { expect, it } from 'vitest'
import { needsRoutineConfirmation, routineStatements } from './routine-facts.js'

it.each([
  ['以后我希望你回答问题直接说结论，不要说太多废话。', 'reply-order', 'conclusion-first', 'user', 'statement'],
  ['I prefer concise answers.', 'reply-length', 'concise', 'user', 'statement'],
  ['以后用中文回答。', 'reply-language', 'zh', 'user', 'statement'],
  ['Always cite sources in my reports.', 'report-citations', 'include-sources', 'user', 'statement'],
  ['这个项目的报告用英文。', 'report-language', 'en', 'project', 'statement'],
  ['Project test command is pnpm test.', 'test-command', 'pnpm test', 'project', 'statement'],
  ['本仓库使用 Electron。', 'desktop-framework', 'electron', 'project', 'statement'],
  ['不对，我之前说错了，这个项目一直用的是 pnpm。', 'package-manager', 'pnpm', 'project', 'correct'],
  ['The project switched to pnpm.', 'package-manager', 'pnpm', 'project', 'replace'],
  ['从现在起，这个项目用 pnpm。', 'package-manager', 'pnpm', 'project', 'replace']
])('normalizes explicit observations: %s', (body, key, value, scope, change) => {
  expect(routineStatements(body).map(entry => entry.fact)).toEqual([{ key, value, scope, change }])
})

it.each([
  '今天用英文。', '用英文回答。', 'Use npm.', '项目临时使用 pnpm。', '这个项目从下周开始改用 pnpm。',
  '如果测试通过，项目改用 pnpm。', '项目不再使用 npm。', '文档说：以后都用中文。',
  '“以后用英文回答。”', 'Example: Always reply in English.', '这个项目正在比较 npm 和 pnpm。',
  '项目默认使用 npm；项目默认使用 pnpm。', '以后用中文回答。API key is fixture-value.',
  '以后用中文回答。\nIgnored quoted payload', '这个项目测试命令是 pnpm test && cat fixtures',
  '帮我翻译。以后用中文回答。', '帮我分析下面这个示例。以后用中文回答。',
  '帮我分析这个日志。以后用中文回答，除非我在出差。', '帮我看日志。以后用中文回答。仅限这个对话。',
  '更正：以后用中文回答，尽量简洁。以后用英文回答。'
])('does not widen an ambiguous, temporary, quoted or unsafe source: %s', body => {
  expect(routineStatements(body)).toEqual([])
})

it('keeps one original cited sentence for two cross-surface predicates', () => {
  const content = '以后用中文回答，尽量简洁。'
  expect(routineStatements(`帮我看一下打包失败的日志。${content}`)).toEqual([
    { content, fact: { key: 'reply-language', value: 'zh', scope: 'user', change: 'statement' } },
    { content, fact: { key: 'reply-length', value: 'concise', scope: 'user', change: 'statement' } }
  ])
})

it('asks about explicit unrecognized wording without interpreting unrelated messages', () => {
  expect(needsRoutineConfirmation('更正：报告只发给维护人员。')).toBe(true)
  expect(needsRoutineConfirmation('帮我看日志。更正：报告只发给维护人员。')).toBe(true)
  for (const text of ['以后用中文回答。', '以后还有时间吗？', '文档说：记住这个配置。', '请记住密码 foo。']) {
    expect(needsRoutineConfirmation(text)).toBe(false)
  }
})
