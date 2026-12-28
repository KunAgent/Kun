import { PatrolConfig, PatrolRepository, type PatrolConfig as Config, type PatrolSchedule } from './github-patrol.js'

// Match a single supported intent, not a substring. Returning null preserves the entire
// user's message for normal chat, including any extra actions or delivery constraints.
export function patrolProposal(text: string, timeZone: string): { draft: Config; needsReview: boolean } | null {
  let rest = text.trim()
  const command = /^\/(?:巡检|patrol)(?=\s|$)/i.exec(rest)
  rest = rest.slice(command?.[0].length ?? 0).trimStart().replace(/^小\s*Kun[，,:： ]*/i, '').replace(/^(?:请\s*)?(?:帮我\s*)?/, '')
  // Slash commands may put owner/repo and the check before the cadence.
  const cadence = rest.match(/每个?工作日|每天|每日|每周(?:[日天一二三四五六](?!次))?|定时巡检|每隔?\s*(?:(?:15|30|60)\s*分钟|半\s*小时|(?:[1一]\s*)?(?:个\s*)?小时)|\bevery\s+(?:weekday|day|week|hour|(?:15|30|60)\s+minutes?)\b/i)
  if (!command && cadence?.index !== 0) return null
  const period = cadence?.[0] ?? ''
  if (period) rest = rest.replace(period, ' ')
  const interval = /分钟|小时|minutes?|hour/i.test(period)
  const every: PatrolSchedule['every'] = interval ? /15/.test(period) ? 'quarterHour' : /30|半/.test(period) ? 'halfHour' : 'hour'
    : /工作日|weekday/i.test(period) ? 'weekday' : /周|week/i.test(period) ? 'week' : 'day'
  const weekday = period.match(/每周([日天一二三四五六])/)?.[1]
  const day = weekday === '天' ? 0 : weekday ? '日一二三四五六'.indexOf(weekday) : undefined
  const clock = rest.match(/(?:(早上|早晨|上午|下午|晚上|中午)\s*)?(\d{1,2})(?:[:：](\d{2})|\s*[点時时](?:(\d{1,2})分?)?)/)
  if (interval && clock) return null
  let hour = Number(clock?.[2] ?? 9)
  if (clock?.[1] && /下午|晚上|中午/.test(clock[1]) && hour < 12) hour += 12
  const time = `${String(hour).padStart(2, '0')}:${String(clock?.[3] ?? clock?.[4] ?? 0).padStart(2, '0')}`
  if (clock) rest = rest.replace(clock[0], ' ')
  let zone = timeZone
  let explicitZone = false
  rest = rest.replace(/北京时间|(?<![\w./-])(?:[A-Za-z]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?|UTC)(?![\w./-])/gi, value => {
    if (explicitZone) return value
    const tz = value === '北京时间' ? 'Asia/Shanghai' : value.toUpperCase() === 'UTC' ? 'UTC' : value
    try { new Intl.DateTimeFormat('en', { timeZone: tz }); zone = tz; explicitZone = true; return ' ' } catch { return value }
  })
  const repo = rest.match(/(?:https:\/\/github\.com\/)?\b([\w-]+\/[\w.-]+)(?![\w./-])/i)
  const repository = repo?.[1]?.replace(/\.git$/i, '') ?? ''
  if (repo) rest = rest.replace(repo[0], ' ')
  const check = rest.match(/\b(?:CI|Issues?)\b/i)?.[0]
  if (!command && !check) return null
  if (check) rest = rest.replace(check, ' ')
  if (check?.toLowerCase() === 'ci') rest = rest.replace(/\bGitHub\s+Actions\b/i, ' ')
  // Unknown text includes second checks, other repositories, unsupported filters and time windows.
  if (rest.replace(/(?:检查|巡检|查看|看看|看|有没有|是否有|这个|仓库|项目|新增|新开|新的|新|失败|的|一次|帮我|请|\b(?:at|check|for|new|failed|failures?|github|in|on|the|repository|repo|monitor|watch)\b|[\s，。！？、!?,:：])/gi, '')) return null
  const draft: Config = { repository, check: check?.toLowerCase() === 'ci' ? 'ci' : 'issues',
    schedule: { every, time, timeZone: zone, ...(every === 'week' ? { weekday: day ?? 1 } : {}) } }
  return { draft, needsReview: !!command || (!clock && !interval) || !PatrolRepository.safeParse(repository).success ||
    !PatrolConfig.safeParse(draft).success || !check || (every === 'week' && day === undefined) }
}
