import { describe, expect, it } from 'vitest'
import { ExecutionTaskStateSchema, type ExecutionTaskStatus } from '../contracts/execution-tasks.js'
import type { ThreadTodoList } from '../contracts/thread-todos.js'
import { makeToolResultItem, makeUserItem } from '../domain/item.js'
import { createThreadRecord } from '../domain/thread.js'
import { createTurnRecord } from '../domain/turn.js'
import { todoContinuationInstruction } from './continuation-instructions.js'
import { hasOpenExecutionTasks, needsExecutionTaskTools, requestsExecutionTasks } from './execution-task-policy.js'

const thread = createThreadRecord({ id: 'thread', title: 'Test', workspace: '/tmp', model: 'test',
  collaboration: { enabled: true, everEnabled: true } })
const turn = createTurnRecord({ id: 'turn', threadId: thread.id, prompt: 'Fix the button and test it.', collaborationEnabled: true })
const item = { id: 'item', threadId: thread.id, turnId: turn.id }
const now = '2026-01-01T00:00:00Z'
const todos: ThreadTodoList = { threadId: thread.id, updatedAt: now,
  items: [{ id: 'old', content: 'Legacy step', status: 'in_progress', createdAt: now, updatedAt: now }] }
const state = (...statuses: ExecutionTaskStatus[]) => ExecutionTaskStateSchema.parse({
  schemaVersion: 1, revision: 1, importedAt: now, updatedAt: now,
  tasks: statuses.map((status, index) => ({ id: `id_${index}`, ownerThreadId: thread.id,
    title: `Step ${index}`, status, revision: 2, createdAt: now, updatedAt: now }))
})

describe('requestsExecutionTasks', () => {
  it.each([
    '生成一个任务清单，逐项执行', '请列出待办事项', '帮我建一份详细的任务列表', '用 TODO list 来跟踪进度',
    '调用 `task_list` 工具', '请把需求拆成任务清单', 'Show me my current task list', 'Use a checklist',
    'Create a to-do list for the release', 'Please call `task_get`', 'List my tasks', 'task_list'
  ])('recognizes explicit tracking: %s', prompt => expect(requestsExecutionTasks(prompt)).toBe(true))

  it.each([
    '帮我分析、修改、验证这个功能', '继续', '研究一下 Todo List 工具还有必要存在吗？', '解释一下 task_update',
    '不要生成任务清单', '不用清单，直接修复', '帮我创建一个 Todo 应用', '在每日笔记里创建待办', '如何使用任务列表？',
    'Fix the task list component', 'Create a todo app', 'Do not use a checklist', 'How do I use task_list?',
    'Read TODO.md', 'Explain “create a checklist”', 'Review this:\n```txt\nmake a task list\n```',
    '> create a checklist\nIs this necessary?', '[INFO] create a task list', 'Check TODO comments'
  ])('does not treat a mention, example or opt-out as a request: %s', prompt => {
    expect(requestsExecutionTasks(prompt)).toBe(false)
  })
})

describe('execution task availability', () => {
  it('keeps an ordinary Code turn clean even when collaboration is enabled', () => {
    expect(needsExecutionTaskTools(thread, turn)).toBe(false)
    expect(needsExecutionTaskTools(thread, { ...turn, messageSource: 'design_continuation' })).toBe(false)
    expect(needsExecutionTaskTools({ ...thread, relation: 'fork', parentThreadId: 'parent' }, turn)).toBe(false)
  })

  it('distinguishes unfinished work from terminal and stale compatibility state', () => {
    expect(hasOpenExecutionTasks(todos)).toBe(true)
    expect(hasOpenExecutionTasks(todos, state())).toBe(false)
    expect(hasOpenExecutionTasks(todos, state('cancelled', 'failed', 'succeeded'))).toBe(false)
    expect(hasOpenExecutionTasks({ ...todos, items: [{ ...todos.items[0], status: 'pending', taskStatus: 'failed' }] })).toBe(false)
    for (const status of ['pending', 'paused', 'waiting', 'running', 'blocked'] as const) {
      expect(needsExecutionTaskTools({ ...thread, executionTasks: state('succeeded', status) }, turn)).toBe(true)
    }
  })

  it('gives a stable, non-authorizing recovery hint only when task_list is callable', () => {
    const tools = [{ name: 'task_list' }]
    const hint = todoContinuationInstruction(todos, undefined, tools)
    expect(hint).toContain('task_list')
    expect(hint).not.toContain('Legacy step')
    expect(todoContinuationInstruction(undefined, state('running', 'paused'), tools)).toBe(hint)
    expect(todoContinuationInstruction(todos, state('failed'), tools)).toBeNull()
    expect(todoContinuationInstruction(todos, undefined, [{ name: 'read' }])).toBeNull()
  })

  it('preserves plan builds, recovery, delegated threads and scheduled / automated work', () => {
    for (const override of [
      { planBuild: true }, { orchestration: 'graph' }, { queueResumeSourceTurnId: 'old' },
      { scheduledFor: now }, { clientRequestId: 'scheduled_123' }, { messageSource: 'background_shell' },
      { messageSource: 'worker_update' }, { messageSource: 'background_subagent' }, { messageSource: 'subagent_resume' }
    ] as const) expect(needsExecutionTaskTools(thread, { ...turn, ...override })).toBe(true)
    expect(needsExecutionTaskTools({ ...thread, relation: 'task' }, turn)).toBe(true)
    expect(needsExecutionTaskTools({ ...thread, relation: 'side', parentThreadId: 'parent' }, turn)).toBe(true)
    expect(needsExecutionTaskTools({ ...thread, roomContext: { kind: 'execution', taskId: 'task', memberId: 'me',
      roomId: 'room', blockedToolNames: [], blockedSkillIds: [], blockedProviderIds: [] } }, turn)).toBe(true)
  })

  it('honors user steering and successful dispatches but not prior turns, failed calls or arbitrary output', () => {
    const steer = makeUserItem({ ...item, text: 'Use a task list' })
    const dispatch = makeToolResultItem({ ...item, toolName: 'worker_create', callId: 'dispatch', output: {} })
    const bash = makeToolResultItem({ ...item, toolName: 'bash', callId: 'shell', output: { status: 'running', session_id: '12345678' } })
    for (const event of [steer, dispatch, bash]) {
      expect(needsExecutionTaskTools(thread, turn, [event])).toBe(true)
      expect(needsExecutionTaskTools(thread, turn, [{ ...event, turnId: 'old' }])).toBe(false)
    }
    expect(needsExecutionTaskTools(thread, turn, [
      makeToolResultItem({ ...item, toolName: 'read', callId: 'read', output: 'create a task list' }),
      makeToolResultItem({ ...item, toolName: 'worker_create', callId: 'denied', isError: true, output: {} }),
      makeToolResultItem({ ...item, toolName: 'bash', callId: 'done', output: { exit_code: 0 } })
    ])).toBe(false)
  })
})
