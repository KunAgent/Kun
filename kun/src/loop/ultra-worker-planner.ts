import type { TurnItem } from '../contracts/items.js'
import { ultraRestriction } from './kun-ultra-intent.js'
import type { UltraResearchTask } from '../contracts/ultra-plan.js'
import { requestText } from './request-text.js'

const confirmation = /^(?:好(?:的)?[，, ]*)?(?:那就做吧|就这么改|开始(?:吧|实施)?|按(?:第?[一二三123]版|刚才的方案|这个方案)来|继续实现刚才说的功能|go ahead|proceed|implement (?:it|that|the plan))[。.!！ ]*$/i
const consultation = /[?？]|如何|怎么|能否|是否|哪些|什么|多少|多大|需要几|工作量|为什么|哪[个里些]|解释|建议|评估|讨论|只看|只读|先别|不要|禁止|暂不|别动|等等|等我|待确认|不用|无需|仅|只需|依赖|串行|先.+再|不(?:要|用|改|写|动|做|实现)|\b(?:how|why|when|where|what|which|whether|explain|suggest|discuss|estimate|only|not|never|no|avoid|without|depends?|dependent|sequential|then|wait|hold|before|until)\b|don['’]t/i

export function requestsUltraImplementation(prompt: string): boolean {
  const text = requestText(prompt).replace(/互不依赖/g, '').replace(/[，, ]*可以吗[?？]$/, '').replace(/^could you please (.+)\?$/i, '$1')
  if (consultation.test(text) || ultraRestriction(prompt)) return false
  return /^(?:好(?:的)?[，, ]*)?(?:那|就|去|请|帮我|麻烦|把|将|分别|并行|同时|直接|现在|独立|为|给|对|前后端|的|两个|多个|模块|功能|继续|\s)*(?:修复|修正|修好|修改|更新|新增|添加|实现|开发|重构|优化|升级|调整|补上|完成|处理好)|^(?:please\s+)?(?:(?:independently|separately|also)\s+)?(?:implement|fix|add|update|modify|refactor|build|patch|improve|upgrade|change)\b/i.test(text)
}

/** Only user-authored scope may cross turns. Never treat an assistant suggestion as permission. */
export function ultraImplementationRequest(prompt: string, messages: readonly string[], history: readonly TurnItem[], turnId: string): string | undefined {
  const latest = messages.at(-1)?.trim()
  if (!latest || ultraRestriction(prompt) || prompt.length > 6000) return
  if (requestsUltraImplementation(latest) && requestsUltraImplementation(prompt)) return prompt
  if (!confirmation.test(latest)) return
  const previous = history.filter(i => i.turnId !== turnId && i.kind === 'user_message').at(-1)
  if (messages.length === 1 && (previous?.kind !== 'user_message' || previous.messageSource || previous.watchAction)) return
  const scope = messages.length > 1 ? messages.slice(0, -1).join('\n') : previous?.kind === 'user_message' ? previous.text : ''
  const combined = `${scope}\n${latest}`
  if (combined.length > 6000 || ultraRestriction(combined) || confirmation.test(scope.trim())) return
  if (requestsUltraImplementation(scope) || /^(?:请|帮我)?(?:设计|规划|plan)\s*.+(?:实现|修改|修复|开发|实施|implementation|fix)/i.test(requestText(scope)) && !consultation.test(requestText(scope))) return combined
}

export function ultraWorkerItems(tasks: UltraResearchTask[], prompt: string) {
  return tasks.map(({ title, scope, acceptance }) => ({
    label: title, taskKind: 'implement', agentSelection: 'auto',
    workspace: { isolation: 'worktree', startFrom: { kind: 'current-head' } },
    context: { files: scope, constraints: ['Ultra: isolated implementation',
      'Write only within the listed paths. Stop and report shared changes or dependencies to the manager.'] },
    task: `${title}\nAcceptance: ${acceptance}\nWrite scope: ${JSON.stringify(scope)}\n` +
      'Report changed paths, checks and remaining risks. Do not delegate or integrate. ' +
      `Original request for context only; do not take on other scopes: ${JSON.stringify(prompt)}`
  }))
}
