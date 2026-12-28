import { redactSecretText } from '../config/secret-redaction.js'
import { codeGoalRequest, isSwarmGoal } from './swarm-command.js'
import { executionIntent } from './execution-intent.js'

export const WORKER_ASSIGNMENT_TOOLS = ['worker_create', 'worker_create_batch', 'worker_send', 'worker_race', 'review_request'] as const

// Check all of the supplied material, not just the command or its display text.
// A privacy policy is a public document; other occurrences of 隐私 still count.
const sensitive = /\b(?:sensitive|confidential|private key|secrets?|credentials?|passwords?|api[-_ ]?keys?|access[-_ ]?tokens?|bearer\s+\S+|personal data|production data|pii)\b|\.env\b|\b(?:sk-|ghp_)[\w-]{12,}|敏感|机密|隐私(?!政策)|密码|密钥|私钥|凭据|凭证|令牌|个人信息|生产数据/i
const stop = /\b(?:stop|cancel|abort|pause)\b(?![- ](?:handlers?|signals?|events?|buttons?|tokens?|logic)\b)|\b(?:never mind|work alone|do it yourself|just answer)\b|(?:停止|暂停|取消)(?!逻辑|机制|按钮|事件|流程|信号|处理|策略|功能)|停下|先别做|别继续|你自己来|只(?:需)?回答/i
const negativeEn = /\b(?:no|not|never|don['’]t|without|skip|avoid|disable)\b[^,.!?;，。！？；\n]{0,35}\b/
const negativeZh = /(?:(?<!互)不(?!同(?!意)|足|够|如|一致|稳定)|(?<![分区识鉴差个])别|禁止|无需|跳过|禁用|勿)[^,.!?;，。！？；\n]{0,16}/
function restrictionPattern(en: RegExp, zh: RegExp) {
  return new RegExp(`${negativeEn.source}(?:${en.source})|${negativeZh.source}(?:${zh.source})`, 'i')
}
const noDelegation = restrictionPattern(
  /(?:delegat\w*|(?:sub[- ]?)?agents?|workers?|sub[- ]?tasks?|dispatch\w*|fan[- ]?out|swarm)\b/,
  /(?:委派|委托|分派|分工|派发|分发任务|拆分|子任务|代理|智能体|助手|agent|worker|swarm)/
)
const noParallel = restrictionPattern(/parallel\w*\b/, /并行|并发/)
const noTools = restrictionPattern(/tools?\b/, /工具|tools?/)
const noShell = restrictionPattern(/(?:commands?|shell|bash)\b/, /命令|终端|shell|bash/)
const noChecks = restrictionPattern(
  /(?:checks?|tests?|testing|verif\w*|validat\w*|reviews?)\b/,
  /(?:检查|验证|测试|复核|审查|test|check)/
)
const noEdits = restrictionPattern(/(?:edits?|editing|modify|modifying|writ(?:e|ing)|changes?|touch|coding)\b/, /(?:修改|编辑|改动|改代码|写入|改文件|写(?:任何|新|实际)?代码|动(?:现有|已有)?(?:代码|文件))/)
const noRetries = restrictionPattern(/retr(?:y|ies|ying)\b/, /重试|重跑|重新执行失败/)

export type ExecutionConstraints = {
  sensitive: boolean
  allowDelegation: boolean
  allowParallelExecution: boolean
  allowRetries: boolean
  allowTests: boolean
  allowShell: boolean
  allowEdits: boolean
  allowTools: boolean
  requireConfirmation: boolean
}

/** Parse separate capabilities. A qualifier on tests is not a ban on commands or agents. */
export function executionConstraints(prompt: string): ExecutionConstraints {
  const intent = executionIntent(prompt)
  const controls = prompt
    .replace(/(?:还是|是否(?:为|是)?|对比|比较|核实|确认)\s*(?:仅|只有)?\s*单个?\s*(?:agent|智能体|代理)(?:\s*[/、或]\s*串行执行)?/gi, ' ')
    .replace(/\bsingle[- ]agent(?=\s+(?:vs\.?|versus|or|and)\s+multi[- ]agent\b)|\bmulti[- ]agent\s+(?:vs\.?|versus|or|and)\s+single[- ]agent\b/gi, ' ')
  const general = controls.replace(/(?:测试|验证|检查|单测|\b(?:tests?|testing|verification|check)\s+)\s*(?:命令|工具|commands?\b|tools?\b)/gi, ' ')
  const solo = /单人|单个?\s*(?:agent|智能体|代理)|独自完成|(?:只|仅)(?:由|用|让|限)?\s*主\s*(?:agent|智能体|代理)|\b(?:single[- ]agent|work solo|(?:main|primary) agent only|only (?:the )?(?:main|primary) agent)\b/i
  return {
    sensitive: sensitive.test(prompt) || redactSecretText(prompt) !== prompt,
    allowDelegation: !stop.test(intent === 'awaiting_confirmation' ? controls.replace(/暂停|\bpause\b/gi, '') : controls) && !noDelegation.test(controls) && !solo.test(controls),
    allowRetries: !noRetries.test(controls),
    allowParallelExecution: !noParallel.test(controls) && !/串行执行|\brun sequentially\b/i.test(controls),
    allowTests: !noChecks.test(controls),
    allowShell: !noShell.test(general),
    allowEdits: intent !== 'analysis' && intent !== 'question' && !noEdits.test(controls) &&
      !/只读|(?:只|仅)(?:需|要)?(?:提|给出?|提供)建议|\b(?:read[- ]only|suggestions? only)\b/i.test(controls),
    allowTools: !noTools.test(general),
    requireConfirmation: intent === 'awaiting_confirmation' || intent === 'plan_only'
  }
}

export function delegationRestriction(policy: ExecutionConstraints): 'sensitive' | 'opt_out' | undefined {
  if (policy.sensitive) return 'sensitive'
  if (!policy.allowTools || !policy.allowDelegation || !policy.allowParallelExecution || policy.requireConfirmation) return 'opt_out'
}

export function ultraRestriction(prompt: string) {
  return delegationRestriction(executionConstraints(prompt))
}

type SchedulingRequest = {
  prompt: string; orchestration?: 'direct' | 'graph'; reasoningEffort?: string
  orchestrationSource?: 'swarm' | 'ultra' | 'explicit'
}

/** Record the admission decision once. Editing a direct prompt cannot grant Graph. */
export function graphSource(request: SchedulingRequest): SchedulingRequest['orchestrationSource'] {
  if (request.orchestrationSource) return request.orchestrationSource
  if (request.orchestration !== 'graph') return
  if (isSwarmGoal(request.prompt)) return 'swarm'
  return request.reasoningEffort === 'kun-ultra' && requestsUltraGraph(codeGoalRequest(request.prompt)) ? 'ultra' : 'explicit'
}

export function editedOrchestration(request: SchedulingRequest, prompt: string, hasAttachments: boolean) {
  const orchestrationSource = graphSource(request)
  if (!orchestrationSource) return {}
  const graph = isSwarmGoal(prompt) || (orchestrationSource === 'explicit'
    ? !ultraRestriction(prompt)
    : request.reasoningEffort === 'kun-ultra' && !hasAttachments && requestsUltraGraph(codeGoalRequest(prompt)))
  return { orchestrationSource, orchestration: graph ? 'graph' as const : 'direct' as const }
}

export function usesDelegationGuard(request: SchedulingRequest): boolean {
  return request.reasoningEffort === 'kun-ultra' || request.orchestration === 'graph' || !!request.orchestrationSource
}

export function graphAdmissionConflict(request: SchedulingRequest) {
  if (request.orchestration !== 'graph') return
  return ultraRestriction(request.prompt)
}

/** Only for identifying a real draft/run. Never activate a mode from a stored goal. */
export function isAgentTreeGoal(goal: string): boolean {
  return isSwarmGoal(goal) || requestsUltraGraph(codeGoalRequest(goal))
}

const stagedRequest = /^(?:请|帮我|请帮我)?\s*(?:按(?:任务)?依赖(?:关系|顺序)?分阶段(?:执行|实施|完成)|分阶段(?:执行|实施|完成)(?=[^。！？\n]{0,80}(?:依赖|验收通过后)))|^(?:please )?(?:execute|implement|run) (?:the |these )?(?:dependent stages|dependency graph|tasks in dependency order)\b/i
const orderedWork = /^(?:请|帮我|请帮我)?\s*先(?:重构|实现|修复|迁移|开发|完成)[^。！？\n]{1,100}验收通过后再(?:重构|实现|修复|迁移|开发|完成)/
const concreteStep = /^(?:先|首先|请|第一步|第一阶段|1[.、])?\s*(?:重构|实现|修复|迁移|开发|完成|更新|修改|添加|拆分|检查|分析|构建|验证|部署|升级|编写|调整|替换|创建)|^(?:first[ ,]+)?(?:update|fix|refactor|implement|migrate|build|deploy|add|create|check|review|test|change|replace|upgrade)\b/i

/** A dependency shape is not authorization. Require an imperative with concrete
 * work, not just the name of an execution strategy or a request for a plan. */
export function requestsUltraGraph(text: string): boolean {
  if (!text || text.length > 6000 || executionIntent(text) !== 'execute') return false
  if (/不要|禁止|\b(?:only|not|never|avoid|without|don['’]t)\b/i.test(text)) return false
  const prefix = stagedRequest.exec(text)
  if (!orderedWork.test(text) && !(prefix && concreteStep.test(text.slice(prefix[0].length).replace(/^[\s:：,，、-]+/, '')))) return false
  return !ultraRestriction(text)
}
