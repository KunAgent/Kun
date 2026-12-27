import { describe, expect, it } from 'vitest'
import type { WatchCandidate } from '@shared/rooms-api'
import { parseWatchRequest, watchMatches } from './watch-language'

const now = new Date(2026, 11, 25, 21, 31)
const tomorrow = new Date(2026, 11, 26, 8).toISOString()
const parse = (body: string) => parseWatchRequest(body, now)

describe('local session watch commands', () => {
  it.each([
    '小 Kun，帮我跟进一下 OCA 那个功能，别只看它说做完了。',
    '帮我跟进 OCA，别只看完成声明',
    'Please follow up on the OCA feature, don’t just take its word for it.',
    'Kun, keep an eye on the OCA session.', 'Watch OCA', 'OCA 那条帮我跟进一下'
  ])('requests auto from the original authorization: %s', body => {
    expect(parse(body)?.topics).toEqual([{ name: 'OCA', target: 'auto' }])
  })

  it.each(['帮我托管登录功能', '登录功能你帮我全程盯着，做好了告诉我', '登录功能你替我决定就好',
    '登录功能交给你，明天我来看结果', '跟进登录功能，只要不涉及发布，其他的你自己处理'])('delegates a named task: %s', body => {
    expect(parse(body)?.topics).toEqual([{ name: '登录功能', target: 'auto' }])
  })
  it.each(['这个需求你帮我全程盯着，做好了告诉我', '这个功能你替我决定就好', '不要托管登录功能', '请不要替我决定',
    '只要不涉及发布，其他的你自己处理', '登录功能别交给你处理', '登录功能你替我决定就好，直接发布'])('never guesses scope: %s', body => {
    expect(parse(body)).toBeUndefined()
  })
  it.each(['帮我托管登录功能，等我确认再发布', '跟进 OCA 等我确认后再部署', '帮我托管登录功能并发布',
    '跟进 OCA，按原要求但所有操作先问我', '跟进 OCA，缺什么让它改好但先问我', '帮我托管其他的',
    'Watch OCA, wait for my approval before deploying'])('does not discard unsupported conditions: %s', body => {
    expect(parse(body)).toBeUndefined()
  })
  it.each(['跟进 OCA，等我确认再实现', '跟进 OCA不要自动实现', 'OCA 那条帮我跟进等我确认'])('keeps a review gate: %s', body => {
    expect(parse(body)?.topics).toEqual([{ name: 'OCA', target: 'auto', requireReview: true }])
  })
  it('retains review and never promotes a narrower instruction', () => {
    expect(parse('帮我跟进登录功能，但是设计稿出来以后让我看看')?.topics)
      .toEqual([{ name: '登录功能', target: 'auto', requireReview: true }])
    expect(parse('帮我托管登录功能，等我确认，只检查')?.topics).toEqual([{ name: '登录功能', target: 'inspect' }])
  })
  it('keeps distinct instructions and a shared local deadline', () => {
    expect(parse('画布那份帮我审一遍，缺什么让它改好，等我看过再写代码。Sculta 那条只看有没有遗漏。都跟到明早八点。'))
      .toEqual({ topics: [{ name: '画布', target: 'auto', requireReview: true }, { name: 'Sculta', target: 'inspect' }], until: tomorrow })
    expect(parse('Review the Canvas session, have it fix gaps, wait for my approval before coding. Only check Sculta for omissions. Watch both until 8 am tomorrow.'))
      .toEqual({ topics: [{ name: 'Canvas', target: 'auto', requireReview: true }, { name: 'Sculta', target: 'inspect' }], until: tomorrow })
    expect(parse('跟进 OCA 和 Sculta，只检查，不要续跑。跟进画布，结束时提醒我就好。')?.topics)
      .toEqual([{ name: 'OCA', target: 'inspect' }, { name: 'Sculta', target: 'inspect' }, { name: '画布', target: 'notify' }])
  })

  it.each([
    ['帮我跟进 OCA，结束时提醒就好', 'notify'], ['OCA 那条只提醒我', 'notify'],
    ['OCA 结束时提醒就好', 'notify'], ['帮我跟进 OCA，只在结束时提醒我，不要续跑', 'notify'],
    ['OCA 那条跟进一下只检查', 'inspect'], ['帮我跟进 OCA，只检查是否遗漏', 'inspect'],
    ['Only notify me when OCA finishes', 'notify'], ['Watch OCA, just notify me, do not resume it', 'notify'],
    ['Watch OCA, only notify me when done', 'notify'], ['Just notify me when the OCA session finishes', 'notify'],
    ['帮我跟进 OCA，只看有没有遗漏', 'inspect'], ['Sculta 那条只看有没有遗漏', 'inspect'],
    ['Watch OCA, just check for gaps', 'inspect'], ['Follow up on OCA, do not continue it', 'inspect']
  ])('does not turn limited instructions into an automatic review: %s', (body, target) => {
    expect(parse(body)?.topics).toEqual([{ name: body.startsWith('Sculta') ? 'Sculta' : 'OCA', target }])
  })

  it.each(['帮我跟进 OCA 到明天上午 08:00', '跟进 OCA 到明早8点', 'watch OCA until tomorrow morning at 8', 'Follow up on OCA until 8am tomorrow'])('reads local wall time: %s', body => {
    expect(parse(body)?.until).toBe(tomorrow)
  })
  it('checks durations, minute precision and the 24h cap without substituting defaults', () => {
    expect(parse('watch OCA for 2 hours')?.until).toBe(new Date(2026, 11, 25, 23, 31).toISOString())
    expect(parse('帮我跟进 OCA 两小时')?.until).toBe(new Date(2026, 11, 25, 23, 31).toISOString())
    expect(parse('跟进 OCA 到明早八点半')?.until).toBe(new Date(2026, 11, 26, 8, 30).toISOString())
    for (const clock of ['今天八点', '明晚十点', '后天', '25:00', '10:70', '明早八点到九点']) {
      expect(parse(`跟进 OCA 到${clock}`)?.until).toBe('')
    }
  })

  it.each(['怎么跟进 OCA？', '能否帮我跟进 OCA', '不要帮我跟进 OCA', 'OCA 那条不要跟进', '请停止跟进 OCA',
    '别跟进 OCA', '跟进 OCA 了吗', '跟进功能的设计', '跟进是什么意思', '讨论一下跟进 OCA 的办法',
    '跟进 OCA 到哪了', 'OCA 那条跟进到哪一步了', 'OCA 那条跟进得怎样', '别盯 OCA', 'OCA 那条跟进后发给张三',
    '“帮我跟进 OCA”这个例子', '我想让你解释一下跟进', '帮我审一遍设计', '帮我跟进 OCA，发给别人',
    'How do I watch OCA?', 'Do not follow up on OCA', 'Follow up with the team', 'Watch out for bugs',
    'Review my code', 'Watch OCA?', 'Watch OCA, then deploy', 'Watch OCA and send it to Bob', '跟进 OCA，不要跟进画布'])('leaves discussion, negatives and unrelated actions alone: %s', body => {
    expect(parse(body)).toBeUndefined()
  })

  it('matches whole title keywords, never guessing by recency or by the prompt', () => {
    const candidates = ['画布多会话交互', '画布状态与渲染逻辑', 'ＯＣＡ 插件一键导入', 'local builds'].map(
      (title, index): WatchCandidate => ({ title, threadId: `${index}`, turnId: 'v1', state: 'running', requirement: 'OCA', workspace: 'app' }))
    expect(watchMatches('oca', candidates)).toEqual([candidates[2]])
    expect(watchMatches('画布', candidates)).toEqual(candidates.slice(0, 2))
    expect(watchMatches('画布 渲染', candidates)).toEqual([candidates[1]])
    expect(watchMatches('不存在', candidates)).toEqual([])
  })
})
