import { codeGoalRequest, parseSwarmCommand } from './swarm-command.js'

export type ExecutionIntent = 'question' | 'analysis' | 'plan_only' | 'awaiting_confirmation' | 'execute' | 'stop' | 'ambiguous'

// Only a whole user reply can release a pending hold. Never search for approval
// inside a quoted example, attachment, conditional statement or question.
export function confirmsExecution(text: string): boolean {
  return /^(?:(?:我)?(?:已经|已)?(?:确认|批准|同意)(?:了)?(?:[，,。\s]*(?:请)?(?:开始|继续|恢复|按计划)?(?:执行|实施|进行|继续|开始))?|(?:i (?:confirm|approve)|confirmed|approved)(?:[, .\s]+(?:please )?(?:continue|proceed|resume|go ahead))?)[。.!！]*$/i.test(text.trim())
}

// Classify the request separately from its dependency shape. Remove scoped
// negatives only for this classification; capability parsing uses the original.
function intentClauses(text: string): string {
  return text
    .replace(/(?:不需要|无需|不用)(?:等(?:待)?)?(?:我|用户)?的?(?:确认|同意|批准)/g, ' ')
    .replace(/(?:不(?:要)?|别|禁止|勿)\s*(?:执行|开始|实施)\s*(?=(?:任何|自动|运行|单元|集成|回归|所有|这些|相关|本地|项目的?)*\s*(?:测试|单测|验证|检查|命令|终端|shell|bash|修改|编辑|写入|重试|子任务))/gi, ' ')
    .replace(/\b(?:do not|don['’]t|never) (?:execute|start|run) (?=(?:(?:any|the|unit|integration|shell|test) )*(?:tests?|checks?|commands?|edits?|changes?|retries)\b)/gi, ' ')
}

export function executionIntent(prompt: string): ExecutionIntent {
  const request = codeGoalRequest(prompt)
  const text = intentClauses(parseSwarmCommand(request) ?? request).trim()
  if (/(?:停止|取消)(?:整个)?(?:当前)?(?:任务|执行)|^(?:停下|停止|取消|stop|cancel|abort)[。.!！]*$/i.test(text)) return 'stop'
  if (/(?:等(?:待)?|待|经|需要|需)(?:我|用户)?的?(?:确认|同意|批准)|(?:确认|同意|批准)前|(?:暂缓|推迟|暂停|先别|暂不|不要|不)(?:开始|执行|实施|动手)|\b(?:(?:wait for|pending|until|before) (?:my |user |your )?(?:approval|confirmation)|do not (?:start|execute|implement)|hold off|defer execution)\b/i.test(text)) return 'awaiting_confirmation'
  if (/(?:先|仅|只(?:需|要)?)(?:给我|给出|列出?|写|做|提供|制定|生成)?(?:一份|一个|执行|实施)?(?:计划|方案|规划)|\b(?:plan(?:ning)? (?:only|first)|only (?:plan|propose))\b/i.test(text)) return 'plan_only'
  if (/[?？]|如何|怎么|是否|能否|什么|为什么|意思|(?:吗|么|呢)[。！!\s]*$|\b(?:what|why|how|should we|can we|is this|would this)\b/i.test(text)) return 'question'
  if (/解释|讨论|举例|(?:先|只|仅)(?:做)?(?:评估|分析|调研|审查|论证|给建议)|\b(?:explain|describe|discuss|assess feasibility|review only|analysis only)\b/i.test(text)) return 'analysis'
  if (!text || /[`]|~~~|暂不|先别|等我|不确定|考虑一下|\b(?:maybe|perhaps|wait)\b/i.test(text)) return 'ambiguous'
  if (/^(?:请|帮我|请帮我)?\s*(?:按(?:任务)?依赖|分阶段|先(?:重构|实现|修复|迁移|开发|完成))|^(?:please )?(?:execute|implement|run)\b/i.test(text)) return 'execute'
  if (/^(?:请|帮我|请帮我)?\s*(?:分析|评估|调研|审查|评审|review\b|analy[sz]e\b|assess\b)/i.test(text) && !/(?:修复|修改|重构|迁移|编写|\b(?:fix|modify|implement|refactor|write)\b)/i.test(text)) return 'analysis'
  return 'ambiguous'
}
