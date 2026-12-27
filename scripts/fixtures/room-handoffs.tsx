import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Room, RoomMessage, WorkbenchLinkEntry } from '@shared/rooms-api'
import { KUN_DEFAULT_AGENT_ID } from '@shared/rooms-api'
import { RoomsWorkspaceView } from '@renderer/components/rooms/RoomsWorkspaceView'
import { publishRoomEvent } from '@renderer/components/rooms/room-event-listeners'
import { SidebarKunRow } from '@renderer/components/chat/SidebarKunRow'
import { RailSlot } from '@renderer/components/workbench/rail-slot'
import { useRailCollapseStore } from '@renderer/components/workbench/rail-collapse'
import { useChatStore } from '@renderer/store/chat-store'
import { applyTheme } from '@renderer/lib/apply-theme'
import i18n from '@renderer/i18n'
import '@renderer/index.css'
import '@renderer/styles/base-shell.css'

// The production private-chat page; only runtime responses are synthetic.
const ROOM_ID = 'handoff-room'
const now = Date.now()
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString()
const room = { id: ROOM_ID, name: '小 Kun', revision: 1, conversationKind: 'user_agent', collaborationMode: 'directed',
  defaultMemberId: 'kun', repositories: [], createdAt: at(-3000), updatedAt: at(-1),
  members: [{ id: 'kun', displayName: '小 Kun', role: 'coordinator', enabled: true, participantAgentId: KUN_DEFAULT_AGENT_ID }] } as unknown as Room

let seq = 0
const message = (id: string, minutes: number, body: string, extra: Partial<RoomMessage> = {}): RoomMessage => ({
  id, roomId: ROOM_ID, messageSeq: ++seq, authorKind: 'member', authorMemberId: 'kun', authorLabelSnapshot: '小 Kun',
  body, bodyRevision: 0, mentionMemberIds: [], attachmentIds: [], references: [], status: 'final', createdAt: at(minutes), ...extra
}) as unknown as RoomMessage
const user = (id: string, minutes: number, body: string) =>
  message(id, minutes, body, { authorKind: 'user', authorMemberId: undefined, authorLabelSnapshot: '我' })
const card = (id: string, minutes: number, title: string) =>
  message(id, minutes, title, { presentationKind: 'workbench_task', workbenchLinkId: 'link-' + id } as Partial<RoomMessage>)

const report = `**本地源码已修好，未提交、推送或发布。** 百度千帆和华为 MaaS 的 Token Plan 中，\`deepseek-v4.1-flash\` 明确声明的图片输入能力，现在能传到请求构造层；没有明确声明的中转服务仍保持纯文本，不会被误判为支持图片。

这次主要修改了：

- \`kun/src/loop/model-provider-profile-scope.ts\`：修正预设能力过滤；
- \`model-context-profile-types.ts\` 和 \`runtime-composition-core.ts\`：传递预设模式。

**验证结果：**相关专项测试 145 项通过，三个 TypeScript 类型检查通过。综合检查里有一项无关测试超时，单独重跑通过。`

const link = (id: string, status: string, title: string, extra: object = {}): WorkbenchLinkEntry => ({
  schemaVersion: 1, id: 'link-' + id, messageId: id, roomId: ROOM_ID, participantAgentId: KUN_DEFAULT_AGENT_ID, memberId: 'kun', kind: 'code_task', surface: 'code',
  status, origin: { kind: 'tool', runId: 'run', toolCallId: id, turnId: 'turn', fresh: true }, createdAt: at(-20), updatedAt: at(-2), revision: 1,
  request: { title, goal: '先找出是哪次写入把已完成的会话改回了待处理，再修复并补一条回归测试。不改动已有的历史数据。', workspaceRoot: '/work/DeepSeek-GUI',
    mode: 'agent', isolation: 'worktree', report: 'final' }, ...extra
}) as unknown as WorkbenchLinkEntry
const result = {
  summary: '已完成修复。', finalExcerpt: '**已完成本地修复和跨层回归验证。** 确认上一轮怀疑的能力过滤问题确实存在，并进行了最小范围修复。\n\n### 一、根因与修复\n\n能力过滤只认显式声明，预设模式没有传下去。',
  changedFiles: ['kun/src/loop/model-context-profile-types.ts', 'kun/src/loop/model-provider-profile-scope.ts',
    'kun/src/server/runtime-composition-core.ts', 'src/main/runtime/kun-runtime-model-config.vision.test.ts', 'src/shared/model-provider-preset-catalog-cloud.ts'],
  commands: [{ command: 'export PATH=/opt/homebrew/bin:$PATH NO_COLOR=1; node_modules/.bin/vitest run kun/src/loop', exitCode: 0 },
    { command: 'export PATH=/opt/homebrew/bin:$PATH; node --max-old-space-size=8192 node_modules/.bin/tsc --noEmit', exitCode: 0 }], finishedAt: at(-5) }

const messages = [
  user('ask-old', -1500, '昨天说的额度问题看完了吗'),
  message('old', -1499, '看完了，结论写在笔记里。'),
  user('ask', -30, '查一下百度千帆和华为 MaaS 的 Token Plan 为什么传不了图片，确认是能力过滤的问题就修掉。'),
  card('fix', -29, '修复 Token Plan 模型的图片能力过滤'),
  message('report', -4, report, { rootRequestId: 'outcome-fix' } as Partial<RoomMessage>),
  card('silent', -3.5, '整理发布说明'),
  user('ask-2', -3, '把 README 的截图换成新版，再查一下历史记录为什么会突然变回待处理。'),
  message('plan', -2.9, '拆成两件事。换截图不碰代码，已经开始了；历史记录这件要改会话状态的写入，先等你看一眼。'),
  card('shots', -2.8, '替换 README 界面截图'),
  card('history', -2.7, '修复历史记录变回待处理')
]
const links = new Map([
  link('fix', 'completed', '修复 Token Plan 模型的图片能力过滤', { threadId: 'thread-fix', outcomeRequestId: 'outcome-fix', result,
    request: { ...link('x', 'completed', '').request, title: '修复 Token Plan 模型的图片能力过滤', isolation: 'inherit' } }),
  link('silent', 'completed', '整理发布说明', { threadId: 'thread-silent', result: { ...result, changedFiles: ['release/release-v0.4.12.md'], commands: [] } }),
  link('shots', 'running', '替换 README 界面截图', { threadId: 'thread-shots', activity: { startedAt: at(-2.2) } })
].map((item) => [item.id, item]))
const pending = link('history', 'awaiting_confirmation', '修复历史记录变回待处理')
links.set(pending.id, pending)

const calls: string[] = [], opened: string[] = []
let platforms: string[] = []
const respond = (status: number, body: unknown) => ({ ok: status < 400, status, body: JSON.stringify(body) })
const live = (statuses: string[]) => [...links.values()].filter((item) => statuses.includes(item.status))
Object.assign(window, { kunGui: {
  platform: 'darwin', getSettings: async () => ({}), logError: async () => undefined,
  personalAgentIm: async () => ({ status: 'targets', targets: platforms.map((provider) => ({ roomId: ROOM_ID, provider, cardId: provider, connectionId: provider })) }),
  runtimeRequest: async (raw: string, method = 'GET') => {
    const url = new URL(raw, 'http://fixture'), path = url.pathname
    if (method !== 'GET') calls.push(method + ' ' + path)
    if (path === '/v1/agents/chat-entry') return respond(200, { roomId: ROOM_ID })
    if (path === '/v1/rooms/sidebar') return respond(200, { entries: [{ id: ROOM_ID, roomId: ROOM_ID, name: '小 Kun', title: '', kind: 'user_agent', members: [],
      pinned: false, archived: false, deleted: false, latestMessageSeq: 1, readSeq: 1, runningCount: 0, attentionCount: 0,
      workbenchTasks: live(['running', 'awaiting_confirmation']).map((item) => ({ id: item.id, status: item.status, title: item.request.title })) }] })
    if (path === '/v1/rooms') return respond(200, { rooms: [room] })
    if (path === `/v1/rooms/${ROOM_ID}`) return respond(200, { room })
    if (path.endsWith('/messages')) return respond(200, { messages })
    if (path.endsWith('/tasks')) return respond(200, { tasks: [] })
    if (path.endsWith('/rules')) return respond(200, { rules: [] })
    if (path.endsWith('/read')) return respond(200, { seq: 999 })
    if (path.endsWith('/models')) return respond(200, { main: { model: 'gpt-6.1-terra', source: 'agent', available: true }, options: [], agent: { revision: 1 } })
    if (path.endsWith('/direct')) return respond(200, { requests: [], approvals: [], userInputs: [], pendingCount: 0, workspace: { path: '/work' } })
    if (path.endsWith('/direct/permissions')) return respond(200, { revision: 1, policy: { approvalPolicy: 'never', sandboxMode: 'danger-full-access', approvalReviewer: 'user' } })
    const one = /\/workbench-links\/([^/]+)(?:\/(\w[\w-]*))?$/.exec(path)
    if (one) {
      const current = links.get(one[1])!
      if (one[2] === 'confirm') {
        const next = { ...current, status: 'queued', revision: current.revision + 1 } as WorkbenchLinkEntry
        links.set(next.id, next)
        setTimeout(() => publishRoomEvent({ roomId: ROOM_ID, kind: 'workbench.link.updated', payload: { linkId: next.id } } as never), 20)
        return respond(200, { link: next })
      }
      return respond(200, { link: current })
    }
    if (path.endsWith('/workbench-links')) return respond(200, { links: live((url.searchParams.get('status') ?? '').split(',')) })
    return respond(404, { error: 'not in fixture: ' + path })
  }
} })

function Fixture() {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    useChatStore.setState({ route: 'agent-chat', runtimeConnection: 'ready' } as never)
    Object.assign(window, { roomHandoffFixture: { ready: true, calls, opened,
      language: (value: string) => i18n.changeLanguage(value),
      theme: (mode: 'light' | 'dark') => applyTheme(mode),
      rail: (collapsed: boolean) => useRailCollapseStore.getState().setCollapsed(collapsed),
      connect: (value: string[]) => { platforms = value; window.dispatchEvent(new Event('focus')) },
      remount: () => setVersion((value) => value + 1) } })
  }, [])
  return <div style={{ display: 'flex', height: '100vh' }}>
    <aside style={{ width: 220, flex: 'none', padding: '56px 10px', background: 'var(--ds-bg-sidebar)' }}><SidebarKunRow runtimeReady /></aside>
    <div style={{ display: 'flex', flex: 1, minWidth: 0, background: 'var(--ds-bg-main)' }}>
      <RoomsWorkspaceView key={version} initialRoomId={ROOM_ID} onOpenThread={(id) => { opened.push(id) }} onOpenPlugins={() => undefined} />
      <RailSlot />
    </div>
  </div>
}

await i18n.changeLanguage('zh')
createRoot(document.getElementById('root')!).render(<Fixture />)
