import { useState, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { ChatBlock } from '../../src/renderer/src/agent/types'
import { ChatTimelineZoomFixture } from './chat-timeline-zoom'
import '../../src/renderer/src/index.css'
import '../../src/renderer/src/styles/base-shell.css'
import '../../src/renderer/src/styles/markdown-code.css'
import '../../src/renderer/src/styles/neutral-polish.css'

// Use the production timeline, store, Markdown and styles. Only host data and
// services are synthetic; this fixture never starts an agent or opens user data.
Object.assign(window, {
  kunGui: {
    platform: 'linux',
    runtimeRequest: async () => ({ ok: true, status: 200, body: JSON.stringify({ buckets: [] }) }),
    openPath: async () => undefined,
    openExternal: async () => undefined,
    writeClipboardText: async () => undefined
  }
})
const [{ MessageTimeline }, { StreamdownAssistant }, { useChatStore }, theme, language] = await Promise.all([
  import('../../src/renderer/src/components/chat/MessageTimeline'),
  import('../../src/renderer/src/components/chat/StreamdownAssistant'),
  import('../../src/renderer/src/store/chat-store'),
  import('../../src/renderer/src/lib/apply-theme'),
  import('../../src/renderer/src/i18n')
])
await language.default.changeLanguage('en')
theme.applyTheme('light')

type FixtureState = { mode: 'timeline' | 'text' | 'zoom'; count: number; id: string; text: string; streaming: boolean }
let current: FixtureState = { mode: 'timeline', count: 500, id: 'chat-a', text: '', streaming: true }
let update: (state: FixtureState) => void = () => undefined
function blocksFor(state: FixtureState): ChatBlock[] {
  const blocks: ChatBlock[] = [{ kind: 'user', id: `${state.id}-user`, turnId: `${state.id}-turn`,
    text: `Inspect a long background task (${state.id}).` }]
  for (let index = 0; index < state.count; index += 1) {
    const common = { id: `${state.id}-step-${index}`, turnId: `${state.id}-turn` }
    blocks.push(index % 2 === 0
      ? { ...common, kind: 'tool', summary: `Read source file ${index}`, status: 'success', toolKind: 'command_execution',
        detail: `Source ${index} inspected.`, meta: { toolName: 'read', path: `/fixture/file-${index}.ts` } }
      : { ...common, kind: 'assistant', text: `**Step ${index}**: verified background result ${index}.\n\nNext, inspect the dependent module.` })
  }
  return blocks
}
// Exercise the ordinary shell path through call/result projection. These are
// inert fixture strings, not commands to execute or a parallel dispatch.
async function toolSequence(mode: 'mixed' | 'running' | 'completed' = 'mixed') {
  const { chatBlockFromItem, mergeChatBlocks } = await import('../../src/renderer/src/agent/kun-mapper')
  await language.default.changeLanguage('zh')
  const id = mode === 'mixed' ? 'tool-sequence' : 'three-commands', turnId = `${id}-turn`
  const blocks: ChatBlock[] = [
    { kind: 'user', id: `${id}-user`, turnId, text: '查看工作区状态和任务卡片的相关文件' }
  ]
  if (mode === 'mixed') blocks.push({ kind: 'system', id: 'wait', turnId,
    text: language.default.t('common:toolUploadWaitStatus', { count: 9 }) })
  const commands = ['git status --short --branch', 'cat AgentDispatchStatusBadge.tsx',
    'cat AgentDispatchCard.tsx', 'cat AgentDispatchCard.test.ts', 'cat agent-dispatch-card-model.ts',
    'cat AgentDispatchWorkerGroup.tsx', 'rg -n worker AgentDispatchCard.tsx']
  const sequence = mode === 'mixed' ? [...commands, ''] : commands.slice(0, 3)
  for (const [i, command] of sequence.entries()) {
    if (i === 5) blocks.push({ kind: 'reasoning', id: 'thinking', turnId, text: '核对工具结果。' })
    const callId = `call_${i}`
    const common = { turnId, threadId: id, role: 'tool', status: 'completed', createdAt: '2026-01-01T00:00:00Z',
      callId, toolName: command ? 'bash' : 'task_create' } as const
    blocks.push(chatBlockFromItem({ ...common, kind: 'tool_call', id: `input_${i}`, status: 'running',
      arguments: command ? { command } : { title: '检查布局' } })!)
    if (mode === 'running' && i === sequence.length - 1) continue
    blocks.push(chatBlockFromItem({ ...common, kind: 'tool_result', id: `output_${i}`,
      output: command ? { command, exit_code: 0, output: 'OK' } : 'OK' })!)
  }
  present({ ...current, mode: 'timeline', id }, mergeChatBlocks(blocks))
}
async function ultraSequence(stage: 'starting' | 'mixed' | 'done') {
  const { chatBlockFromItem, mergeChatBlocks } = await import('../../src/renderer/src/agent/kun-mapper')
  await language.default.changeLanguage('zh')
  const id = 'ultra-flow', turnId = `${id}-turn`
  const blocks: ChatBlock[] = [{ kind: 'user', id: `${id}-user`, turnId, text: '优化攻击轨迹和地图细节',
    meta: { ultra: { phase: stage === 'done' ? 'synthesize' : 'investigate', reason: 'investigating', planned: 3 } } }]
  for (const [index, label] of ['攻击轨迹', '场景材质', '预警检查'].entries()) {
    const done = stage === 'done' || (stage === 'mixed' && index === 2)
    const common = { turnId, threadId: id, role: 'tool', createdAt: '2026-01-01T00:00:00Z',
      callId: `call_kun_ultra_scope_${index}`, toolName: 'delegate_task' } as const
    blocks.push(chatBlockFromItem({ ...common, kind: 'tool_call', id: `start_${index}`, status: done ? 'completed' : 'running',
      arguments: { label, profile: 'explore' } })!)
    if (stage !== 'starting') blocks.push(chatBlockFromItem({ ...common, kind: 'tool_result', id: `result_${index}`,
      status: done ? 'completed' : 'running', output: { childId: `child_${index}`, label,
        status: done ? 'completed' : 'running', summary: done ? `${label}已核对` : '' } })!)
  }
  if (stage === 'done') blocks.push({ kind: 'assistant', turnId, id: 'final', text: '已汇总调查结果。' })
  present({ ...current, mode: 'timeline', id }, mergeChatBlocks(blocks))
  if (stage === 'done') useChatStore.setState({ busy: false, currentTurnId: null, currentTurnUserId: null,
    threads: useChatStore.getState().threads.map(thread => ({ ...thread, status: 'completed' as const })) })
}
function present(next: FixtureState, blocks = blocksFor(next)): void {
  current = next
  useChatStore.setState({
    route: 'chat', workspaceRoot: '/fixture', activeThreadId: next.id,
    runtimeConnection: 'ready', threadLoadingId: null, threadRefreshingId: null,
    busy: true, busyUnconfirmed: false, currentTurnId: `${next.id}-turn`,
    currentTurnUserId: `${next.id}-user`, currentTurnStartedAtMs: Date.now(),
    threads: [{ id: next.id, title: next.id, updatedAt: new Date().toISOString(),
      status: 'running', model: 'fixture', mode: 'agent', workspace: '/fixture' }],
    blocks, liveAssistant: '', liveReasoning: '',
    threadHasMoreHistory: false, turnStartedAtByUserId: {}, turnDurationByUserId: {},
    turnReasoningFirstAtByUserId: {}, turnReasoningLastAtByUserId: {}
  })
  update(next)
}
const fixture = {
  ready: false,
  ultraSequence, toolSequence,
  load: (count: number, id = 'chat-a') => present({ ...current, mode: 'timeline', count, id }),
  append: (count: number) => present({ ...current, count: current.count + count }),
  text: (text: string, streaming = true) => present({ ...current, mode: 'text', text, streaming }),
  zoom: (scale: number) => {
    theme.applyUiFontScale(scale)
    present({ ...current, mode: 'zoom' })
  },
  theme: theme.applyTheme
}
Object.assign(window, { chatRenderingFixture: fixture })
function Fixture(): ReactElement {
  const [state, setState] = useState(current)
  update = setState
  const blocks = useChatStore((value) => value.blocks)
  return <main className="fixture-shell">
    <header>Background conversation rendering | {state.id} | {state.count} records</header>
    <section className="fixture-stage ds-chat-stage">
      {state.mode === 'timeline' ? <MessageTimeline key={state.id} blocks={blocks}
        liveReasoning="" live="" activeThreadId={state.id} runtimeConnection="ready"
        onRetryConnection={() => undefined} onOpenSettings={() => undefined} />
        : state.mode === 'zoom' ? <ChatTimelineZoomFixture />
        : <div data-testid="reveal-output"><StreamdownAssistant text={state.text} streaming={state.streaming} /></div>}
    </section>
  </main>
}
present(current)
createRoot(document.getElementById('root')!).render(<Fixture />)
fixture.ready = true
