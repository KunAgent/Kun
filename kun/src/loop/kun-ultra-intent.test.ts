import { describe, expect, it } from 'vitest'
import { assessUltraRequest, classifyUltraIntent, ultraRestriction, ultraWorkShape } from './kun-ultra-intent.js'

describe('assessUltraRequest', () => {
  it.each([
    '现在怪物攻击的轨迹好丑啊，看看怎么优化一下\n还有我觉得地图还是太粗糙了',
    '我看我们 Kun 的 Ultra 好像没有调用 subagent 或者 worker，帮我看看怎么回事',
    '登录按钮有时候没反应，另外侧栏也不更新了',
    'The queue is not starting, can you take a look?',
    'The indicator doesn’t work when I switch tabs',
    '还要优化一下页面，以及检查设置界面',
    'Also improve the sidebar and the search panel',
    '文件明明改了，为什么还是不生效？',
    '帮我整体优化一下启动速度',
    'Optimize startup performance'
  ])('gathers scope before proposing disjoint work: %s', prompt => {
    expect(assessUltraRequest(prompt)).toMatchObject({ complexity: 'medium', uncertainty: 'high', strategy: 'explore' })
  })

  it.each([
    'Hi!', '早上好', '谢谢！', 'What does the parser do?', '解释一下什么是任务队列',
    'Summarize the crash report', 'Translate this error into Chinese', '帮我修改这封邮件',
    '请把这个按钮改成蓝色', 'Rename the config file'
  ])('keeps direct work local: %s', prompt => {
    expect(assessUltraRequest(prompt).strategy).toBe('direct')
  })
})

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


describe('Ultra task shape and constraints', () => {
  it.each([
    '对比 Kun 和 Codex 的源码实现，确认是否真正使用了多个 sub agent / worker 并行执行 workflow，还是仅单 agent / 串行执行；不直接改代码。',
    '对比两个仓库的取消逻辑和子 Agent 并行执行，检查失败处理与重试',
    '对比两个项目的源码实现，给出差距和改造建议',
    '只读分析两个仓库中不同的 worker 调度实现',
    'Compare the single-agent vs multi-agent behavior across two repositories'
  ])('splits a source comparison and requests an independent audit: %s', prompt => {
    expect(ultraRestriction(prompt)).toBeUndefined()
    expect(['complex', 'alternatives']).toContain(classifyUltraIntent(prompt))
    expect(ultraWorkShape(prompt)).toMatchObject({ roles: ['source', 'counterpart'], researchReview: true })
  })

  it.each(['不要开 worker', '我不同意派子代理', '只用单 Agent', '本轮串行执行', '别调用工具',
    '不用并行', '不要拆分', 'No workers', 'work solo', 'No parallelism'])('does not erase restrictions: %s', text => {
    expect(ultraRestriction(`对比两个仓库是多 Agent 还是单 Agent / 串行执行。${text}`)).toBe('opt_out')
  })

  it('does not expose credential-like assignments in pasted material', () => {
    expect(ultraRestriction('Refactor the API module.\n```\nsession_token=example\n```')).toBe('sensitive')
  })

  it('distinguishes disjoint edits, architecture choices and diagnostics', () => {
    const prompt = '独立开发多个模块，分别修改前后端并验证'
    expect(classifyUltraIntent(prompt)).toBe('complex')
    expect(ultraWorkShape(prompt).independentWrites).toBe(true)
    expect(ultraWorkShape('设计一个分布式调度架构').roles).toEqual(['explore', 'alternatives', 'risk'])
    expect(ultraWorkShape('排查登录崩溃').roles).toEqual(['trace', 'tests'])
    expect(ultraWorkShape('对比两种方案并实现登录模块').researchReview).toBe(false)
  })
})
