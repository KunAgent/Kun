import { PatrolConfig, PatrolRepository, type PatrolConfig as Config } from './github-patrol.js'

/** Only the local user composer interprets this narrow proposal syntax. Nothing in a room transcript is scanned. */
export function patrolProposal(text: string, timeZone: string): { draft: Config; needsReview: boolean } | null {
  const value = text.trim()
  const command = /^\/(?:巡检|patrol)(?:\s|$)/i.test(value)
  if (!command && (!/^(?:请|帮我|小\s*Kun[，,:： ]*)?\s*(?:每个工作日|每天|每日|每周|定时巡检|every\s+(?:weekday|day|week))/i.test(value) ||
    !/(?:CI\b|Issue\b|GitHub|巡检)/i.test(value))) return null
  const repository = value.match(/(?:https:\/\/github\.com\/)?\b([\w-]+\/[\w.-]+)(?=[\s，。；,;!?？]|$)/i)?.[1]?.replace(/\.git$/i, '') ?? ''
  const check = /\bCI\b/i.test(value) ? 'ci' : 'issues'
  const every = /工作日|weekday/i.test(value) ? 'weekday' : /每周|every\s+week\b/i.test(value) ? 'week' : 'day'
  const weekday = value.match(/每周([日天一二三四五六])/)?.[1]
  const day = weekday === '天' ? 0 : weekday ? '日一二三四五六'.indexOf(weekday) : undefined
  const clock = value.match(/(\d{1,2})[:：](\d{2})|(?:(早上|早晨|上午|下午|晚上|中午)\s*)?(\d{1,2})\s*[点時时](?:(\d{1,2})分?)?/)
  let hour = Number(clock?.[1] ?? clock?.[4] ?? 9)
  if (clock?.[3] && /下午|晚上|中午/.test(clock[3]) && hour < 12) hour += 12
  const time = `${String(hour).padStart(2, '0')}:${String(clock?.[2] ?? clock?.[5] ?? 0).padStart(2, '0')}`
  const explicitZone = value.match(/\b([A-Za-z]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)\b/g)?.filter(zone => zone !== repository)
    .find(zone => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true } catch { return false } })
  const zone = explicitZone ?? (/北京时间/.test(value) ? 'Asia/Shanghai' : /\bUTC\b/i.test(value) ? 'UTC' : timeZone)
  const draft: Config = { repository, check, schedule: { every, time, timeZone: zone, ...(every === 'week' ? { weekday: day ?? 1 } : {}) } }
  return { draft, needsReview: command || !clock || !PatrolRepository.safeParse(repository).success || !PatrolConfig.safeParse(draft).success ||
    !/\b(?:CI|Issue)s?\b/i.test(value) || (every === 'week' && day === undefined) }
}
