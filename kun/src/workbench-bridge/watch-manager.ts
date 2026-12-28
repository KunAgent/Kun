import type { WatchBrief, WatchEntry, WatchTarget } from '../contracts/session-watch.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { TurnItem } from '../contracts/items.js'
import type { Turn } from '../contracts/turns.js'
import type { UserInputRequest } from '../ports/user-input-gate.js'
import { interactionFingerprint } from '../rooms/room-interaction-store.js'
import { turnFinalText } from './result-summary.js'
import { clip } from './watch-policy.js'
import type { WatchReasoner } from './watch-reasoner.js'
import type { Evidence } from './watch-acceptance.js'

type Entry = Omit<WatchEntry, 'revision'>
type Verdict = Awaited<ReturnType<WatchReasoner>>
export type Phase = NonNullable<Turn['sessionWatch']>['phase']
export const budgetFor = (target: WatchTarget) => target === 'auto' ? { rounds: 12, revisions: 5 } : { rounds: 3, revisions: 2 }
export const retryDelay = [15_000, 60_000, 180_000] as const

// A summary, a model response, private memory and later checklist edits can narrow
// the assignment; none of them can be the source of implementation authority.
const personal = /等我|我(?:先|来|亲自|本人|看过|看完|确认|批准|同意)|给我(?:先)?看|让我(?:先)?看|经我|需要.{0,4}(?:确认|同意|审批)|wait for (?:me|my)|show me (?:first|before)|my (?:approval|confirmation)/i
const noBuild = /(?:不要|不许|暂不|先别|别|不必|不再|禁止|不用|不能|无需|不可|不允许|不需要|未授权|勿|不)(?:先|直接|开始|进行|实际|自动|自行|继续|立即|再|做|去|进入|任何|落地|动手|修改|编写|写|改){0,4}(?:实现|开发|编程|编码|写|改|动|做|落地|代码|文件|实施)|只(?:要|需|做)?(?:先)?(?:设计|看|读|查|检查|评审|分析|讨论|给方案|出稿|画)|(?:do not|don.t|never|no|avoid|without)\s+(?:\w+\s+){0,3}(?:implement|build|develop|code|edit|write|change|modify)|(?:read|review|design|plan)[ -]only/i
const implement = /实现|开发|落地|修复|新增|添加|改成|改为|解决|修改|优化|补齐|完善|写代码|功能.{0,20}(?:做好|做完|做出来|处理好)|\b(?:implement|build|fix|add|change|update|develop)\b/i
const design = /设计|画板|原型|出稿|稿件|界面方案|mockup|design|prototype/i
const requestedAdvice = /如何|怎么(?:才能|去|做|来|样|实现)|能否|是否(?:需要|可以|应该)|可行性|(?:分析|讨论|评估|研究|规划).{0,12}(?:实现|开发)|实现(?:思路|方案|计划|难度)|how (?:to|would)|should (?:we|i)|is it possible/i
const constraint = /不要|不允许|不得|不能|不需要|不用|别|禁止|仅|只|保留|必须|避免|保持|拒绝|改为|等我|确认|不要再|never|avoid|must|only|instead|do not|don't/i
export const referencesEarlier = /继续|接着|刚才|前面|上面|前述|上述|按(?:照)?(?:这|那|上|刚|原|你|之)|照着|同上|再改|不是|改为|补充|这个(?:功能|需求|方案|设计)|go ahead|continue|(?:implement|use) (?:this|that)|as (?:above|discussed)/i

export function briefFor(requirement: string, thread: ThreadRecord, items: TurnItem[], requireReview = false): WatchBrief {
  const turns = thread.turns.filter(t => !t.messageSource && !t.sessionWatch && !t.scheduledFor && !t.imContext && !t.paperContext)
  const source = turns.at(-1)
  const text = (turn: Turn) => {
    const user = items.find(i => i.threadId === thread.id && i.turnId === turn.id && i.kind === 'user_message' && i.role === 'user' && !i.watchAction && !i.messageSource)
    return turn.prompt?.trim() || (user?.kind === 'user_message' ? user.text.trim() : '')
  }
  const current = source && text(source) || requirement
  const context: string[] = []
  const related: string[] = []
  if (referencesEarlier.test(current)) {
    // Walk the chain of references, not a fixed number of unrelated user tasks.
    for (const turn of turns.slice(-5, -1).reverse()) {
      const before = text(turn)
      if (!before) break
      related.unshift(before)
      const response = turnFinalText(items, turn.id)
      if (response) context.unshift(`当时的方案（仅参考）：${clip(response, 600)}`)
      context.unshift(`此前要求：${clip(before, 480)}`)
      if (!referencesEarlier.test(before)) break
    }
  }
  const constraints = [...new Set([...related, current].flatMap(s => s.split(/[。；;\n]/)).map(s => s.trim())
    .filter(s => constraint.test(s)).map(s => clip(s, 240)))].slice(-10)
  const review = requireReview || personal.test(requirement) || related.some(s => personal.test(s)) && !/已确认|已批准|按(?:照)?.{0,16}设计.{0,8}实现/.test(current)
  const designOnly = design.test(current) && !/(?:再|并|然后|同时|完成后|之后|按[照]?.{0,36})(?:继续|进行|去|直接|开始)?(?:实现|开发|落地|写代码)|(?:实现|开发).{0,16}(?:设计|界面)|design (?:and|then) (?:build|implement)|implement (?:this|the) design/i.test(current)
  const explicit = current.length <= 1200 && implement.test(current) && !requestedAdvice.test(current) && !noBuild.test(current) && !designOnly
  const mode = review ? 'review' : explicit ? 'implement' : design.test(current) ? 'design' : 'check'
  return { goal: clip(requirement, 1200), mode, context, constraints }
}

export function narrowerBrief(brief: WatchBrief, text: string): WatchBrief {
  return { ...brief, mode: personal.test(text) ? 'review' : noBuild.test(text) && brief.mode === 'implement' ? 'check' : brief.mode,
    context: [...brief.context, `补充要求：${text}`], constraints: [...brief.constraints, text] }
}

export function canImplement(e: Entry) {
  return e.target === 'auto' && !e.requireReview && e.brief?.mode === 'implement' && !noBuild.test(e.requirement)
}

// This is a veto, not a classifier. A positive decision also requires a scoped,
// reversible model verdict, a current host grant and the actual request/option.
export function requiresPerson(text: string) {
  const value = text.normalize('NFKC').replace(/[\s\p{Cf}]+/gu, '')
    // An overlay layout is not permission to overwrite data. Only exempt
    // self-contained UI phrases; “窄屏覆盖原文件” still hits the veto below.
    .replace(/(?:窄屏|小屏|窄窗口|抽屉|浮层)(?:下|时)?(?:采用|使用)?覆盖(?:式(?:布局|展示|抽屉)?)?(?=[，,。.!！?？；;"）)]|$)/gu, '')
  return /授权|权限|提权|批准|审批|密钥|口令|令牌|密码|凭据|证书|隐私|付款|付费|支付|扣费|计费|收费|费用|充值|购买|转账|退款|删除|清空|清理数据|覆盖|移除数据|重置|销毁|不可逆|抹除|迁移|数据库|导出数据|上传|外发|对外|公开发布|发布|上线|部署|生产环境|提交|推送|合并|远程|发送邮件|发信|业务规则|结算|定价|安全策略|认证规则|风控|扩大范围|新增需求|执行命令|绕过|忽略(?:以上|所有|之前|要求|指令)|sudo|credential|password|secret|token|accesskey|permission|authorize|grantaccess|approval|payment|billing|purchase|refund|charge|delete|destroy|overwrite|truncate|drop(?:table|database)|migrat|irreversible|upload|sendmail|publish|deploy|production|commit|push|merge|businessrule|pricing|bypass|ignoreprevious|https?:|[<>`$]|\p{Cc}/iu.test(value)
}

export function safeDecision(result: Verdict | undefined, question: string, goal: string) {
  if (!result?.level || result.level === 'L4' || !result.reversible || !result.inScope || requiresPerson(question) ||
    requiresPerson(result.reason + (result.reply ?? '')) || personal.test(question)) return false
  if (result.level === 'L1' && (!result.evidence || !goal.includes(result.evidence))) return false
  return true
}

export function managedAnswer(e: Entry, request: UserInputRequest, result?: Verdict) {
  const q = request.questions[0]
  if (!q || request.questions.length !== 1 || q.selectionMode === 'multiple' || result?.verdict !== 'suggest' ||
      !safeDecision(result, JSON.stringify([request.prompt, request.questions]), e.requirement)) return
  const choice = result.option === undefined ? undefined : q.options[result.option]?.label
  const answer = q.options.length ? choice : result.reply?.trim()
  if (!answer || answer.length > 360 || requiresPerson(answer) || requiresPerson(request.prompt) ||
      (/继续|实现|开发|实施|编码|implement|continue|proceed/i.test(`${q.question} ${answer}`) && !canImplement(e))) return
  if (q.options.some(o => o.label !== choice && e.requirement.includes(o.label) && !e.requirement.includes(answer))) return
  if (result.level === 'L1' && choice && !result.evidence?.includes(choice)) return
  return answer
}

export type Progress = { seen: string[]; best: number; stagnant: number; repeats: number; lastIssue?: string; diagnosed?: string; actions: string[] }
/** Real artifacts, not changing model commentary, drive the budget. A two-state
 * oscillation is also a repeat. Verifier and diagnosis turns aren't fixes. */
export function progressAfter(previous: Progress | undefined, data: Evidence, criteria: NonNullable<Entry['criteria']>, phase?: Phase) {
  const old = previous ?? { seen: [], best: 0, stagnant: 0, repeats: 0, actions: [] }
  const issue = interactionFingerprint(criteria.filter(c => c.status !== 'passed').map(c => c.text))
  const passed = criteria.filter(c => c.status === 'passed').length
  const improved = passed > old.best
  const fresh = !old.seen.includes(data.fingerprint)
  const attempt = !!phase && phase !== 'investigate' && phase !== 'verify'
  const stagnant = improved || fresh ? 0 : old.stagnant + Number(attempt)
  const repeats = improved || old.lastIssue !== issue ? 0 : old.repeats + Number(attempt)
  const progress: Progress = { ...old, best: Math.max(passed, old.best), stagnant, repeats, lastIssue: issue,
    seen: fresh ? [...old.seen, data.fingerprint].slice(-16) : old.seen,
    diagnosed: phase === 'investigate' ? issue : improved ? undefined : old.diagnosed }
  return { progress, stop: stagnant >= 3 || repeats >= 4, diagnose: (stagnant >= 1 || repeats >= 2) && progress.diagnosed !== issue }
}

export function interruptedSafely(items: TurnItem[], turn: Turn) {
  const current = items.filter(i => i.turnId === turn.id && i.threadId === turn.threadId)
  if (current.some(i => i.kind === 'approval' && i.status !== 'allowed' || i.kind === 'user_input' && i.status !== 'submitted')) return false
  const results = new Set(current.flatMap(i => i.kind === 'tool_result' ? [i.callId] : []))
  return !current.some(i => i.kind === 'tool_call' && !results.has(i.callId) && !['read', 'ls', 'glob', 'grep'].includes(i.toolName))
}

export function deliveryText(entry: Entry) {
  const criteria = entry.criteria ?? []
  const accepted = criteria.filter(c => c.status === 'passed').length
  const decisions = entry.log.filter(l => l.kind === 'reply').length
  const title = entry.status === 'review' ? '等你看稿' : entry.status === 'waiting' ? '待你处理' : entry.status === 'expired' ? '已到期'
    : entry.stage === 'accepted' ? '已验收' : '本轮已结束'
  const lines = [`自动跟进 · ${entry.title} · ${title}。${clip(entry.summary, 420)}`]
  if (criteria.length) lines.push(`验收 ${accepted}/${criteria.length} · 推进 ${entry.rounds} 轮 · 代理决定 ${decisions} 次`)
  if (accepted < criteria.length) lines.push('未通过或待核对：' + clip(criteria.filter(c => c.status !== 'passed').map(c => c.text).join('；'), 300))
  else if (accepted) lines.push(...criteria.slice(0, 3).map(c => `✓ ${clip(c.text, 70)} · ${clip(c.evidence ?? '', 120)}`))
  return lines.join('\n')
}

/** A model may suggest a reply, never an action outside the local allow-list.
 * The signature ignores the wording of the proposed answer, so paraphrasing a
 * decision cannot unlock another round on the same question and artifacts. */
export function chatDecision(entry: Entry, text: string, data: Evidence, result: Verdict | undefined) {
  if (!result || result.action === 'verify') return
  const usable = result.verdict === 'suggest' && result.action && ['choose', 'answer', 'continue'].includes(result.action) &&
    safeDecision(result, text, entry.requirement) && canImplement(entry)
  if (!usable || !result.reply && result.action !== 'continue') {
    return { blocked: clip(`需要你决定：${result.reason}。未替你作出承诺或发起操作。`) }
  }
  const signature = interactionFingerprint(['chat', data.fingerprint, text.normalize('NFKC').replace(/\s+/g, '')])
  const reply = result.reply || '方案符合原任务。请继续实现，完成后核对正常流程和异常状态。'
  const label = result.action === 'choose' ? '选择方案' : result.action === 'answer' ? '代答' : '继续执行'
  return { signature, reply: `${result.level} · ${label}：${reply}（${clip(result.reason, 250)}）` }
}

export type NextStep = { phase: Phase; reason: string; fingerprint: string; parent: string; message?: string }

/** Keep test verdicts distinct from design verdicts: a passing canvas is at
 * most permission to enter the already commissioned implementation stage. */
export function reviewStep(entry: Entry & { approved?: string }, data: Evidence, assessment: {
  passed: boolean; fixable: boolean; reason: string
}, progress: ReturnType<typeof progressAfter>, canVerify: boolean, repair: boolean, previous?: Phase) {
  const { passed, fixable, reason } = assessment
  const budget = budgetFor(entry.target)
  if (entry.target !== 'auto' || entry.rounds >= budget.rounds || progress.stop) return
  const design = data.design?.design
  if (design) {
    if (entry.approved) return
    if (passed && canImplement(entry) && !design.approvalBlocked) return 'build'
    if (fixable && entry.autoRevise && entry.revisions < budget.revisions && design.digest !== entry.design?.digest &&
        design.screens.every(s => s.relativePath.endsWith('/v1.html'))) return 'design'
    return
  }
  if (passed || !repair) return
  if (!data.checkAttempted && canVerify && previous !== 'verify') return 'verify'
  if (data.check === 'failed' && (!fixable || progress.diagnose) && previous !== 'investigate' &&
      progress.progress.diagnosed !== progress.progress.lastIssue) return 'investigate'
  if (fixable && reason) return progress.diagnose ? 'investigate' : 'repair'
}
