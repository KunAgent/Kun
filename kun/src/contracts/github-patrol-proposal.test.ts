import { expect, it } from 'vitest'
import { patrolProposal } from './github-patrol-proposal.js'

const parse = (text: string) => patrolProposal(text, 'Asia/Shanghai')

it.each([
  '每天早上 9 点提醒我整理待办', '每天巡检办公室', '每周一检查 GitHub 上的待办',
  '每天 9 点看看 octo/demo', '每天 9 点提醒我跟进 CI', '每天看看 Issue 列表并整理待办',
  '每天 9 点看看 octo/demo CI、Issues', '每小时检查 octo/demo CI 和 octo/other CI',
  '每天 9 点查看 octo/demo CI，发到群里', '每天 9 点和 18 点检查 octo/demo CI',
  '/巡检 octo/demo CI\n检查 octo/other Issue', '/patrol every hour check octo/demo issues and CI',
  '每天 9 点检查 octo/demo Issue，创建待办', '每隔 5 分钟检查 octo/demo CI',
  '每小时 09:00 看 octo/demo CI', '每天 UTC 北京时间 9 点看 octo/demo CI',
  'every day at 09:00 check octo/demo issues for label critical', '/巡检任务'
])('leaves the full unsupported or compound message in chat: %s', text => {
  expect(parse(text)).toBeNull()
})

it.each([
  ['每隔 15 分钟', 'quarterHour'], ['每半小时', 'halfHour'], ['每 30 分钟', 'halfHour'],
  ['每小时', 'hour'], ['每隔 1 小时', 'hour'], ['每60分钟', 'hour'],
  ['every 15 minutes', 'quarterHour'], ['every 30 minutes', 'halfHour'], ['every hour', 'hour']
])('parses %s without requiring a wall clock', (period, every) => {
  expect(parse(`${period} check octo/demo for CI failures`)).toMatchObject({
    needsReview: false, draft: { repository: 'octo/demo', check: 'ci', schedule: { every } }
  })
})

it('preserves single-check commands, including repository-first order and incomplete drafts', () => {
  expect(parse('/巡检')).toMatchObject({ needsReview: true, draft: { repository: '' } })
  expect(parse('/巡检 octo/demo 每周日下午 3:05 检查 CI')).toMatchObject({ needsReview: true,
    draft: { repository: 'octo/demo', check: 'ci', schedule: { every: 'week', weekday: 0, time: '15:05' } } })
  expect(parse('/patrol https://github.com/octo/demo.git issues every hour')).toMatchObject({ needsReview: true,
    draft: { repository: 'octo/demo', check: 'issues', schedule: { every: 'hour' } } })
  expect(parse('小 Kun，请帮我每个工作日早上 9 点看看 octo/demo 有没有新失败的 CI')).toMatchObject({ needsReview: false,
    draft: { check: 'ci', schedule: { every: 'weekday', time: '09:00' } } })
  expect(parse('every day at 09:30 utc check octo/demo for new issues')).toMatchObject({ needsReview: false,
    draft: { repository: 'octo/demo', check: 'issues', schedule: { every: 'day', time: '09:30', timeZone: 'UTC' } } })
  expect(parse('每天 9 点看看这个仓库有没有新 Issue')?.needsReview).toBe(true)
  expect(parse('每天 29:90 检查 octo/demo CI')?.needsReview).toBe(true)
})
