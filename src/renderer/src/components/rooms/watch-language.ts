import type { WatchCandidate, WatchTarget } from '@shared/rooms-api'

// A small, local command grammar. Never infer permission from a candidate's prompt,
// a mention in a discussion, or the instructions for a neighbouring session.
type Topic = { name: string; target: WatchTarget; requireReview?: true }
export type WatchRequest = { topics: Topic[]; until?: string }
export type WatchPicker = { pick: 'one' | 'many'; requireReview: boolean }

// “This task” in the DM has no trustworthy Code turn. Recognize a handoff,
// but never use a recent thread, a guessed title or the whole list as its target.
export function parseWatchPicker(body: string): WatchPicker | undefined {
  if (body.length > 300) return
  const text = body.normalize('NFKC').trim().replace(/[。.!\s]+$/, '').replace(/^(?:小\s*kun|kun)\s*[,、:]?\s*/i, '')
  const [head, ...rest] = text.split(/[,。;!\n]+/).map(s => s.trim())
  const personalReview = /^(?:但(?:是)?|不过)?(?:设计稿?(?:出来|做好|完成)?(?:以?后)?)?(?:让我看看|给我看|等我确认|我先看)(?:再实现|再开发)?$/
  const handoff = /^(?:这(?:个|条|些|几个|几条)(?:需求|会话|任务|功能))(?:都)?(?:你(?:帮我|替我)?(?:全程)?(?:盯着|决定|处理|跟进)|交给你(?:负责|处理|跟进|托管)?)(?:就好|就行|吧|了)?$/
  const followUp = /^(?:请|麻烦)?(?:帮我|替我)?(?:全程|自动)?(?:跟进|托管)(?:一下)?(?:这(?:个|条|些|几个|几条)(?:需求|会话|任务|功能))?$/
  if (!handoff.test(head) && !followUp.test(head) && !/^只要不涉及发布,\s*其他的?你自己处理$/.test(text)) return
  if (rest.some(part => !endToEnd.test(part) && !personalReview.test(part))) return
  return { pick: /这(?:些|几个|几条)/.test(head) ? 'many' : 'one', requireReview: rest.some(part => personalReview.test(part)) }
}

const follow = /^(?:(?:请你?|麻烦你?)?\s*(?:帮我|替我|给我)?\s*(?:自动|持续|全程)?(?:跟进|托管|盯着|盯住|盯|照看)(?:一下|下)?\s*|(?:please\s+)?(?:follow[ -]?up\s+(?:on\s+)?|watch\s+|keep an eye on\s+|monitor\s+|take (?:care|charge) of\s+))/i
const inspect = /^(?:(?:只|仅)(?:检查|看|审查|验收|核对)|(?:only|just) (?:check|inspect|review)\b|(?:不要?|别)(?:续跑|推进|修改|改动|继续|让它改|改)|(?:do not|don't|don’t) (?:continue|resume|modify|change)\b)/i
const notify = /^(?:(?:只(?:要|需)?|仅)(?:在)?(?:结束|完成|做完)?(?:时|后|了)?(?:通知|提醒|告诉)(?:我|就好|即可|就行|$)|(?:结束|完成|做完)(?:时|后|了)(?:通知|提醒|告诉)(?:我|就好|即可|就行)|(?:only |just )(?:notify|remind|alert|ping) me\b|(?:notify|remind|alert|ping) me when\b)/i
const qualifier = /^(?:(?:别|不要|不能)只看(?:它说做完了|完成声明)|(?:漏了|缺什么|缺了|有遗漏|有缺)(?:就)?让它(?:改好|补齐|补上)|按原要求(?:检查|验收)|(?:do not|don't|don’t) just take its word for it|(?:have|ask|let) it (?:fix|revise) (?:gaps|omissions))$/i
// A DM can narrow an assignment, never grant implementation or outside access.
const needsReview = /^(?:(?:但(?:是)?|不过)?(?:设计稿?(?:出来|完成|做好|做完)?(?:以?后)?|开始(?:写代码|实现)前)?(?:先)?(?:等我(?:看过|确认|批准)?|给我看(?:看)?|让我(?:先)?看(?:看|一下)?|(?:需要|经|由|让)我确认|我先看|先别写(?:代码)?|不(?:要)?(?:自动)?(?:写代码|实现|开发))(?:(?:以?后)?再(?:写代码|实现|开发|继续))?|wait for (?:me|my (?:approval|confirmation))(?: before (?:coding|implementing))?|show me (?:the )?design|ask me before (?:coding|implementing))$/i
const unsafeTopic = /^(?:其[他它]|剩下|当前|最近|刚才|上面|下面|这些|那些|这几个)(?:的|会话|任务|功能|需求)?$|不要|不许|先问我|等我|让我确认|发布|部署|上线|付款|提交代码|推送代码|\b(?:deploy|publish|delete|send|merge|push|approve)\b/i
const invalidTopic = (t: Topic) => t.name.length < 2 || t.name.length > 90 || generic.test(t.name) || unsafeTopic.test(t.name)
const endToEnd = /^(?:做好了?(?:以后)?(?:告诉|通知)我|完成后再(?:通知|告诉)我|明天我来看结果|只要不涉及发布|(?:其他的?)?你(?:自己处理|替我决定|来决定)(?:就好|就行)?|(?:let me know|tell me) when (?:it.s )?(?:done|ready))$/i
const delegate = /^(.{1,90}?)\s*(?:你(?:来)?(?:帮我|替我)?(?:全程)?(?:盯着|跟进|托管|照看|决定)|(?:都)?交给你(?:全程)?(?:处理|负责|跟进|托管)?)(?:就好|就行|吧|了)?$/
const clockPrefix = /(?:都|一起|统一|最晚)?(?:跟进到|跟到|盯到|截止到?|到(?=\s*(?:今|明|后天|早|上|中|下|晚|凌晨|[\d一二两三四五六七八九十])))|\b(?:(?:watch|follow|monitor) (?:them |both |all )*)?(?:until|till)\b/i
const numerals = '零一二三四五六七八九'
function number(value: string) {
  if (/^\d+$/.test(value)) return Number(value)
  const chinese = value.replace('两', '二')
  if (/^[零一二三四五六七八九]$/.test(chinese)) return numerals.indexOf(chinese)
  const match = chinese.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/)
  if (!match) return NaN
  return (match[1] ? numerals.indexOf(match[1]) : 1) * 10 + (match[2] ? numerals.indexOf(match[2]) : 0)
}

// Interpret local wall time, not UTC. An empty string is an invalid explicit
// deadline, never permission to substitute the default on the user's behalf.
function deadline(value: string, now: Date): string {
  const time = value.trim().toLowerCase()
  const duration = time.match(/^([\d一二两三四五六七八九十]+)\s*(小时|分钟|hours?|hrs?|minutes?|mins?)$/)
  const date = new Date(now)
  if (duration) {
    date.setTime(now.getTime() + number(duration[1]) * (/^(分钟|min)/.test(duration[2]) ? 60000 : 3600000))
  } else {
    const match = time.replace(/\bat\b/g, '').replace(/\s+/g, '').match(/^(今天|明天|今晚|明早|明晚|today|tomorrow|tonight)?(凌晨|早上?|上午|中午|下午|晚上|morning)?(\d{1,2}|[一二两三四五六七八九十]{1,3})(?:点钟?(半|[\d零一二三四五六七八九十]{1,3}分?)?|:(\d\d))?(am|pm)?(today|tomorrow|tonight)?(morning)?$/)
    if (!match || (match[1] && match[7])) return ''
    let hour = number(match[3])
    const minute = match[4] === '半' ? 30 : number(match[4]?.replace(/分$/, '') ?? match[5] ?? '0')
    const pm = /晚|下午|中午|pm|tonight/.test(time)
    const am = /早|上午|凌晨|am|morning/.test(time)
    if (hour > 23 || minute > 59 || (pm && am) || (am && hour > 12) || (match[6] && (hour < 1 || hour > 12))) return ''
    if (pm && hour < 12) hour += 12
    if (am && hour === 12) hour = 0
    if (/明|tomorrow/.test(time)) date.setDate(date.getDate() + 1)
    date.setHours(hour, minute, 0, 0)
    if (!match[1] && !match[7] && date <= now) date.setDate(date.getDate() + 1)
    if (date.getHours() !== hour || date.getMinutes() !== minute) return ''
  }
  return date > now && date.getTime() - now.getTime() <= 86400000 ? date.toISOString() : ''
}

function topicName(text: string) {
  return text.trim().replace(/^(?:the |那(?:个|条|份)|关于|把|「|“|")/i, '').replace(/(?:吧|for me)$/i, '').trim()
    .replace(/(?:的?[那这](?:个|份|条)(?:会话|任务|功能|项目|设计稿)?|会话|」|”|"|\s+(?:feature|task|session|thread|one))$/i, '').trim()
}

const discussion = /[?`@]|(?:怎么|如何|为什么|什么是|是什么意思|能否|讨论|解释|想了解|取消|停止|了吗|了没|怎么样|进展如何|[吗呢]$)|\b(?:why|how|what is|cancel|stop watching|instead of)\b/i
const negative = /(?:别|不|不要|不用|无需|不需要|不想|不要再|别再)\s*(?:帮我|让你|请你|自动|继续|再)?\s*(?:全程)?(?:跟进|托管|盯|照看|审|提醒|代替|替我决定|交给你)|\b(?:don't|don’t|do not|never|stop)\s+(?:watch|monitor|follow|review|take (?:care|charge))/i
const progressQuestion = /跟进.{0,60}(?:到哪|得怎样|进展|什么情况|咋样|到什么|到几|到第)|(?:跟进|watch)\s*(?:是指|意味着|means?\b)/i
const generic = /^(?:计划|方式|方法|进度|情况|一下|功能|全部|所有|这个|那个|是|有没|out |send |deploy |publish |merge |with |about |it$|all |my |this )/i
const englishAction = /^(?:(?:only|just) (?:check|inspect|review)|review|(?:only |just )?(?:notify|remind|ping) me when) /i
const topicFirst = /^(.{1,90}?)(?:[那这](?:条|份|个)(?:会话|任务|功能)?|会话|\s+(?:session|thread))\s*(?:请|帮我)?\s*(跟进|盯一下|审一遍|审一下|审稿|只看|只检查|只提醒|只通知|结束时提醒|only check|just notify)(.*)$/i

function limit(command: string): WatchTarget | undefined {
  if (notify.test(command)) return 'notify'
  if (inspect.test(command)) return 'inspect'
}

export function parseWatchRequest(body: string, now = new Date()): WatchRequest | undefined {
  if (body.length > 1000) return
  let text = body.normalize('NFKC').trim().replace(/[。.!\s]+$/, '').replace(/^(?:小\s*kun|kun)\s*[,、:]?\s*/i, '')
  if (!text || discussion.test(text) || negative.test(text) || progressQuestion.test(text)) return
  const clock = clockPrefix.exec(text) ?? /\bfor (?=\d+\s*(?:hours?|hrs?|minutes?|mins?)\b)|\s*(?=[\d一二两三四五六七八九十]+\s*(?:小时|分钟)$)/i.exec(text)
  const until = clock ? deadline(text.slice(clock.index + clock[0].length), now) : undefined
  if (clock) text = text.slice(0, clock.index).trim().replace(/\.$/, '')
  const clauses = text.split(/[,。;!\n]+|\.\s+|\s+and\s+(?=(?:only |just |please |follow up |watch |review |wait for ))/i).map(s => s.trim()).filter(Boolean)
  const topics: Topic[] = []
  let current: Topic[] = []
  let requested = false
  for (const clause of clauses) {
    const command = clause.replace(/^(?:另外|同时|再帮我|also |please )/i, '')
    if (current.length && needsReview.test(command)) {
      for (const topic of current) if (topic.target === 'auto') topic.requireReview = true
      continue
    }
    if (current.length && endToEnd.test(command)) continue
    const delegation = !follow.test(command) && command.match(delegate)
    if (delegation) {
      const subject = delegation[1].trim()
      if (/^(?:这个|那个|这些|那些|这几个|几个|所有|全部)|[不别勿]|发布|部署|付款|删除|权限|提交/.test(subject)) return
      current = subject.split(/、|和|以及/).map(name => ({ name: topicName(name), target: 'auto' }))
      if (current.some(invalidTopic)) return
      topics.push(...current)
      requested = true
      continue
    }
    const prefix = command.match(follow)?.[0]
    const limited = limit(command)
    const suffix = !limited && (command.match(topicFirst) ?? command.match(/^(.{1,90}?)\s*(结束时提醒|完成时提醒|完成后通知|结束后通知)(.*)$/))
    const nextTopic = /^(?:only|just) (?:check|inspect|review) (?!it\b|for\b|whether\b|if\b|that\b)|^(?:only |just )?(?:notify|remind|ping) me when (?!it\b|done\b|finished\b|complete\b)/i.test(command)
    if (!prefix && !suffix && !nextTopic && current.length && (limited || qualifier.test(command))) {
      // A later "don't resume" must not upgrade a reminder to an inspection.
      if (limited) for (const topic of current) if (topic.target !== 'notify') { topic.target = limited; delete topic.requireReview }
      continue
    }
    let subject: string
    let instruction = command
    if (prefix) {
      requested = true
      subject = command.slice(prefix.length)
      const tail = subject.match(/^(.+?)((?:只|仅)(?:检查|看|提醒|通知|在结束时提醒)|(?:结束|完成)时提醒|(?:just|only) (?:notify|check|inspect|review)\b)(.*)$/i)
      if (tail) {
        subject = tail[1]; instruction = tail[2] + tail[3]
        if (!limit(instruction)) return
      }
    } else if (suffix) {
      subject = suffix[1]
      instruction = suffix[2] + suffix[3]
      if (/^(?:跟进|盯一下|审)/.test(instruction)) {
        const tail = suffix[3].replace(/^(?:一下|下)?\s*/, '')
        if (tail && !limit(tail) && !qualifier.test(tail) && !needsReview.test(tail)) return
        if (limit(tail)) instruction = tail
      } else if (!limit(instruction)) return
      requested ||= /^(?:跟进|盯一下)/.test(instruction) || !!limit(instruction) || /帮我审/.test(command)
    } else if (englishAction.test(command)) {
      subject = instruction.replace(englishAction, '')
        .replace(/ (?:for (?:omissions|gaps|missing items)|(?:is )?(?:done|complete|finished)|finishes|ends)$/i, '')
      requested ||= /\b(session|thread)\b/i.test(subject) || !!clock || notify.test(command) || (clauses.length > 1 && /wait for my|have it fix/i.test(text))
    } else return
    // Keep a trailing restriction even when the user omitted punctuation.
    const trailing = subject.match(/^(.+?)\s*((?:等我|先别写|不(?:要)?(?:自动)?(?:写代码|实现|开发)|让我看看|设计稿出来后让我看).*)$/)
    if (trailing && !needsReview.test(trailing[2])) return
    if (trailing) subject = trailing[1]
    const review = !!trailing || needsReview.test(instruction.replace(/^(?:跟进|盯一下|审一遍|审一下|审稿)(?:一下|下)?\s*/, ''))
    const target = limit(instruction) ?? 'auto'
    current = subject.split(/、|和|以及|\s+(?:and|&)\s+/i).map(name => ({ name: topicName(name), target, ...(review && target === 'auto' ? { requireReview: true as const } : {}) }))
    if (current.some(invalidTopic)) return
    topics.push(...current)
  }
  return requested && topics.length ? { topics, until } : undefined
}

// Require every title keyword. OCA must not match 'local'. Never use recency
// to break a tie, and don't expose unrelated prompt text while matching.
export function watchMatches(name: string, candidates: WatchCandidate[]) {
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
  const query = normalize(name)
  const exact = candidates.filter(c => normalize(c.title) === query)
  if (exact.length) return exact
  const tokens = query.split(' ').map(word => {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp((/^[a-z0-9]/.test(word) ? '(?<![a-z0-9])' : '') + escaped + (/[a-z0-9]$/.test(word) ? '(?![a-z0-9])' : ''))
  })
  return candidates.filter(c => tokens.every(token => token.test(normalize(c.title))))
}
