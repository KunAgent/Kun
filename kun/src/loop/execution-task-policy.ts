import { isTerminalExecutionTaskStatus, type ExecutionTaskState } from '../contracts/execution-tasks.js'
import type { TurnItem } from '../contracts/items.js'
import type { ThreadRecord, ThreadTodoList } from '../contracts/threads.js'
import type { Turn } from '../contracts/turns.js'
import { requestText } from './request-text.js'

/** Prefer the canonical aggregate, even when empty. Legacy projections can
 * represent failed/cancelled tasks as pending, so prefer taskStatus there. */
export function hasOpenExecutionTasks(todos?: ThreadTodoList, state?: ExecutionTaskState): boolean {
  if (state) return state.tasks.some(task => !isTerminalExecutionTaskStatus(task.status))
  return todos?.items.some(item => item.taskStatus
    ? !isTerminalExecutionTaskStatus(item.taskStatus) : item.status !== 'completed') ?? false
}

const taskNoun = /待办|任务清单|任务列表|\b(?:to[ -]?dos?|todolist|checklist|tasks?|task_(?:create|update|get|list))\b/i
const optOut = /不要|不用|无需|不需要|别用|别建|禁止|关闭|禁用|避免|\b(?:no|not|never|don['’]t|without|avoid|skip|disable)\b/i
const discussion = /如何|为什么|是否|怎么使用|\b(?:how (?:do|to|can)|why|should I|explain)\b/i
const explicitTool = /(?:^|调用|使用|用|\b(?:use|call|run)\s+(?:the\s+)?)\s*task_(?:create|update|get|list)\b/i
const chineseRequest = /(?:创建|新建|生成|建|做|列出?|给我|整理|拆成|拆分为|维护|跟踪|更新|显示|查看|查询|恢复|继续|使用|用|按)\s*(?:一下|一份|一个|一张|个|份|这份|当前|本次|详细|项目|我的|执行|的|\s){0,5}(?:任务清单|任务列表|待办(?:清单|列表|事项)?|to[ -]?do(?:\s*list)?\b|checklist\b)/i
const englishRequest = /\b(?:make|create|generate|give me|write|build|maintain|track|show|list|view|check|update|resume|use|split into|break into)\s+(?:(?:me|a|an|the|my|our|this|current|project|detailed|persistent|execution|progress|as|with|into)\s+){0,4}(?:to[ -]?dos?(?:[ -]?list)?|task[ -]list|checklist|list of tasks|tasks)\b/i

/** Enable for a requested checklist, not a mention in code, logs or a discussion of Todo tooling. */
export function requestsExecutionTasks(prompt: string): boolean {
  if (!taskNoun.test(prompt)) return false
  const text = requestText(prompt.replace(/`(task_(?:create|update|get|list))`/g, '$1'))
  if (/每日笔记|日记|今日待办|今天的待办|\bdaily notes?\b/i.test(text)) return false
  return text.split(/[。！？；，.!?;,]/).some(part => {
    const clause = part.trim()
    if (optOut.test(clause) || discussion.test(clause)) return false
    if (explicitTool.test(clause)) return true
    if (/工具|功能|组件|应用|页面|注释|\b(?:app|component|tool|feature|widget|comment)s?\b/i.test(clause)) return false
    return chineseRequest.test(clause) || englishRequest.test(clause) ||
      /^(?:任务清单|任务列表|待办清单|待办列表|to[ -]?do list|task list|checklist)$/i.test(clause)
  })
}

const coordinationTools = new Set(['delegate_task', 'worker_create', 'worker_create_batch', 'worker_send', 'worker_race'])

function startedWork(item: TurnItem): boolean {
  if (item.kind !== 'tool_result' || item.status !== 'completed' || item.isError) return false
  if (coordinationTools.has(item.toolName)) return true
  // Only the host's structured session metadata counts, never arbitrary stdout.
  const job = item.output
  return (item.toolName === 'bash' || item.toolName === 'background_shell') &&
    job !== null && typeof job === 'object' && 'status' in job && job.status === 'running' &&
    'session_id' in job && typeof job.session_id === 'string'
}

/** Shared by the native loop and external bridges. Collaboration permission
 * alone is not participation: it defaults to true on ordinary Code threads. */
export function needsExecutionTaskTools(
  thread: ThreadRecord, turn: Turn, history: readonly TurnItem[] = turn.items ?? []
): boolean {
  if (hasOpenExecutionTasks(thread.todos, thread.executionTasks)) return true
  if (turn.planBuild || turn.interruptedResume || turn.queueResumeSourceTurnId || turn.subagentResume) return true
  if (turn.scheduledFor || turn.clientRequestId?.startsWith('scheduled_') ||
    (turn.messageSource && turn.messageSource !== 'design_continuation')) return true
  if (turn.orchestration === 'graph' || thread.executionUnit || thread.relation === 'task' ||
    thread.roomContext?.taskId || (thread.relation === 'side' && thread.parentThreadId && !thread.roomContext)) return true
  if (requestsExecutionTasks(turn.prompt)) return true
  // Include steering and actual dispatches in this turn only.
  return history.some(item => item.turnId === turn.id && (
    (item.kind === 'user_message' && !item.messageSource && item.text !== turn.prompt && requestsExecutionTasks(item.text)) ||
    startedWork(item)
  ))
}
