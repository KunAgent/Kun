import { describe, expect, it } from 'vitest'
import { classifyUltraIntent } from './kun-ultra-intent.js'

describe('classifyUltraIntent', () => {
  it.each([
    '', '你好', '继续', '好，就这么改', 'Do it', 'Fix it please', 'What about the tests?',
    'Compare two travel plans and recommend one', '帮我设计两套海报方案并比较优缺点',
    'Write a short script for a movie', '帮我修改这封邮件',
    'Explain how to refactor this module', '解释一下缓存架构的权衡', 'What is a race condition?'
  ])('keeps conversation, non-code work and ambiguous requests direct: %s', prompt => {
    expect(classifyUltraIntent(prompt)).toBe('direct')
  })

  it.each([
    'Fix a typo in `src/app.tsx`', 'Update `compare.ts`', 'Edit refactor.ts', 'Rename the parser function', 'Add a unit test for parsing dates',
    '把登录按钮的文案改成“继续”', '在 foo.ts 里修复拼写错误', '给这个函数补个单测'
  ])('recognizes focused edits: %s', prompt => {
    expect(classifyUltraIntent(prompt)).toBe('focused')
  })

  it.each([
    'Update the API across multiple packages', 'Refactor the auth module',
    'Debug the intermittent crash', 'Find the root cause of the CI regression',
    '跨模块修改路由和配置', '重构登录模块并补充测试', '排查启动时偶发卡死的原因'
  ])('recognizes broad changes or investigation: %s', prompt => {
    expect(classifyUltraIntent(prompt)).toBe('complex')
  })

  it.each([
    'Compare two approaches to refactor the cache and implement the better one',
    'Design a scalable distributed scheduler', 'Weigh the trade-offs of Redis vs SQLite for this repo',
    '设计一个高并发任务队列架构', '对比两种数据库迁移方案的优缺点，然后动手实现'
  ])('prioritizes design choices over implementation: %s', prompt => {
    expect(classifyUltraIntent(prompt)).toBe('alternatives')
  })

  it.each([
    'No delegation', 'Do not spawn sub-agents', 'Don’t delegate', 'Without using any tools',
    'Skip verification', 'No checks', 'Do not run tests', 'STOP', 'This is confidential',
    '不要委派', '别开子代理', '无需验证', '不要运行测试', '禁止调用工具', '先暂停', '涉及用户隐私'
  ])('respects explicit constraints regardless of complexity: %s', restriction => {
    expect(classifyUltraIntent(`Refactor the server. ${restriction}`)).toBe('direct')
    expect(classifyUltraIntent(`${restriction}，对比两种缓存设计方案`)).toBe('direct')
  })

  it.each([
    'Update the API key in config', 'Refactor the auth module using `.env`',
    '排查数据库连接失败，日志中有密钥', 'Fix the bug\n```\npassword=example\n```'
  ])('does not promote sensitive prompts: %s', prompt => {
    expect(classifyUltraIntent(prompt)).toBe('direct')
  })

  it.each([
    'Hi\n```ts\n// refactor the parser and compare designs\n```',
    '继续\n> 设计一个分布式缓存架构', '“重构整个代码仓库”', '`fix the login bug`',
    '[ERROR] refactor failed in app.ts\n    at run (app.ts:2:1)', '日志：排查模块初始化失败', 'DEBUG compare cache options',
    'error-refactor the server', 'warn: compare cache options',
    'What happened?\n~~~\nrefactor the entire codebase'
  ])('ignores quoted instructions and log lines: %s', prompt => {
    expect(classifyUltraIntent(prompt)).toBe('direct')
  })

  it('does not promote a focused request based on pasted material', () => {
    const pasted = '```\ncompare architecture options for the cache\n```\n[INFO] refactor all modules\n'
    expect(classifyUltraIntent(`${pasted}Fix the button label`)).toBe('focused')
  })
})
