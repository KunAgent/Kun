import { useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { getProvider } from '../../agent/registry'
import type { ThreadDetail } from '../../agent/provider-types'
import type { ChatBlock } from '../../agent/types'
import { interruptDeadlineMs, useInterruptCountdown } from '../chat/interrupt-card/interrupt-countdown'
import { isLivePendingUserInput, questionMaxSelections, questionMinSelections, USER_INPUT_OTHER_LABEL } from '../chat/user-input-panel-logic'
import { useComposerUserInput, type PendingUserInputBlock } from '../chat/use-composer-user-input'
import { canvasThread } from './canvas-agent-session'
import { activityFiles, activityText, type ExecutionInfo, executionInfo, failureReason, noticeBlock, noticeSummary, pendingRequests } from './canvas-activity'

export type AgentView = 'chat' | 'execution' | 'changes'
const views = { chat: ['对话', 'Chat'], execution: ['执行', 'Execution'], changes: ['变更', 'Changes'] } as const

export function ActivityBar({ view, select, zh, blocks, needs }: {
  view: AgentView; select: (view: AgentView) => void; zh: boolean; blocks?: ChatBlock[]; needs: number
}) {
  const [expanded, setExpanded] = useState(false)
  const notices = useMemo(() => blocks?.filter(noticeBlock) ?? [], [blocks])
  return <>
    <div className="ic-activity-bar" role="group" aria-label={zh ? '会话视图' : 'Session view'}>
      {(['chat', 'execution', 'changes'] as const).map(key => <button key={key} type="button"
        aria-pressed={view === key} onClick={() => select(key)}>{views[key][zh ? 0 : 1]}</button>)}
      {(notices.length > 0 || needs > 0) && <button type="button" className="ic-notifications" aria-expanded={expanded}
        onClick={() => setExpanded(value => !value)}>
        {notices.length > 0 && <span>{zh ? '后台通知' : 'Updates'} · {notices.length}</span>}
        {needs > 0 && <strong>{zh ? '需要你' : 'Needs you'} · {needs}</strong>}
        <span aria-hidden>{expanded ? '▴' : '▾'}</span>
      </button>}
    </div>
    {expanded && blocks && (notices.length > 0 || needs > 0) && <div className="ic-activity-notices">
      {needs > 0 && <strong>{zh ? '请回答问题或检查待确认事项。' : 'Answer a question or review a pending request.'}</strong>}
      {notices.slice(-12).reverse().map(block => <div key={block.id}>{noticeSummary(block, zh)}</div>)}
      {notices.length > 12 && <small>{zh ? '仅显示最近 12 条' : 'Showing the latest 12 updates'}</small>}
    </div>}
  </>
}

function DiffRow({ path, patch }: { path: string; patch: string }) {
  const [open, setOpen] = useState(false)
  return <details className="ic-activity-row" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><bdi>{path}</bdi> · Diff</summary>
    {open && <pre>{patch.split('\n').map((line, i) => <span key={i} data-sign={line[0]}>{line}{'\n'}</span>)}</pre>}
  </details>
}

function ExecutionRow({ tool, zh }: { tool: ExecutionInfo & { failed: boolean }; zh: boolean }) {
  const [expanded, expand] = useState(false)
  return <div className="ic-activity-row" data-error={tool.failed}>
    {tool.receipt}{tool.metrics && <small>{tool.metrics}</small>}
    {tool.reason && <div>{tool.reason}</div>}
    {tool.output && <details onToggle={event => expand(event.currentTarget.open)}>
      <summary>{zh ? '查看终端输出' : 'View terminal output'}</summary>
      {expanded && <pre>{tool.output}</pre>}
    </details>}
  </div>
}

export function CanvasActivity({ view, detail, root, zh, open }: {
  view: Exclude<AgentView, 'chat'>; detail: ThreadDetail; root: string; zh: boolean; open: () => void
}) {
  const { blocks } = detail
  const files = useMemo(() => view === 'changes' ? activityFiles(blocks, root) : [], [blocks, view, root])
  const tools = useMemo(() => {
    const entries: (ExecutionInfo & { id: string; failed: boolean })[] = []
    if (view !== 'execution') return entries
    // One extra row signals overflow. Don't decode old output on every tick.
    for (let i = blocks.length - 1; i >= 0 && entries.length <= 100; --i) {
      const block = blocks[i]
      if (block.kind === 'tool' && !block.meta?.toolCallSuppressed) {
        entries.push({ id: block.id, failed: block.status === 'error', ...executionInfo(block, zh) })
      } else if (block.kind === 'system' && block.runtimeError) {
        entries.push({ id: block.id, failed: true, receipt: zh ? '运行错误' : 'Runtime error', reason: failureReason(block.text) })
      }
    }
    return entries
  }, [blocks, view, zh])
  const empty = view === 'execution' ? (zh ? '暂无工具执行记录' : 'No tool activity recorded')
    : (zh ? '暂无可显示的文件变更' : 'No file changes to show')
  return <div className="ic-activity-panel" role="region" aria-label={views[view][zh ? 0 : 1]}>
    <div className="ic-activity-heading"><span>{zh ? '当前会话 · 已加载记录' : 'Loaded session history'}</span>
      <button type="button" onClick={open}>{zh ? '在 Code 中查看' : 'View in Code'}</button></div>
    {!files.length && !tools.length && <div className="canvas-agent-empty">{empty}</div>}
    {tools.slice(0, 100).map(tool => <ExecutionRow key={tool.id} tool={tool} zh={zh} />)}
    {files.slice(0, 100).map(({ path, patch }) => patch
      ? <DiffRow key={path} path={path} patch={patch} />
      : <div key={path} className="ic-activity-row"><bdi>{path}</bdi> <small>{zh ? '无可用 Diff' : 'No diff available'}</small></div>)}
    {(tools.length > 100 || files.length > 100 || detail.hasMoreHistory) &&
      <button type="button" onClick={open}>{zh ? '在 Code 中查看更多' : 'See more in Code'}</button>}
  </div>
}

// Only reuse complete, unambiguous questions. Never display a redacted choice
// but send its original label. Leave provider-specific/expired asks to Code.
export function answerKey(block: PendingUserInputBlock, turnId?: string): string | undefined {
  if (!turnId || block.turnId !== turnId || !block.id || typeof block.requestId !== 'string' || !block.requestId.trim() ||
    !isLivePendingUserInput(block) || block.answeredAt || block.answeredBy ||
    block.answers?.length || !Array.isArray(block.questions) || !block.questions.length || block.questions.length > 3) return
  const deadline = interruptDeadlineMs(block.createdAt, block.timeoutSeconds)
  if (block.timeoutSeconds != null && (!deadline || deadline <= Date.now())) return
  const ids = new Set<string>()
  const safe = (s: string) => typeof s === 'string' && s.length <= 2000 && activityText(s) === s &&
    !/\[redacted\]|<redacted>|password|passphrase|api[ _-]?key|token|secret|credentials?|private[ _-]?key|令牌|密码|验证码|口令|密钥/i.test(s)
  for (const q of block.questions) {
    if (!q || typeof q.id !== 'string' || !q.id.trim() || q.id in Object.prototype || ids.has(q.id) || !safe(q.question) || !q.question.trim() ||
      !safe(q.header ?? '') || !Array.isArray(q.options) || q.options.length > 20 ||
      (q.selectionMode && !['single', 'multiple'].includes(q.selectionMode))) return
    ids.add(q.id)
    const labels = new Set<string>()
    for (const option of q.options) {
      if (!option || !safe(option.label) || !option.label.trim() || option.label !== option.label.trim() ||
        option.label === USER_INPUT_OTHER_LABEL || labels.has(option.label) || !safe(option.description ?? '')) return
      labels.add(option.label)
    }
    if (q.selectionMode !== 'multiple' && (q.minSelections != null || q.maxSelections != null)) return
    if (q.selectionMode === 'multiple' && (!q.options.length || (q.minSelections != null && questionMinSelections(q) !== q.minSelections) ||
      (q.maxSelections != null && questionMaxSelections(q) !== q.maxSelections))) return
  }
  return JSON.stringify([turnId, block.id, block.requestId, block.questions, deadline])
}

const submitting = new Set<string>()

export function CanvasAnswer({ block, identity, root, threadId, zh, fallback, refresh, paused }: {
  block: PendingUserInputBlock; identity: string; root: string; threadId: string; zh: boolean
  fallback: ReactElement; refresh: () => void; paused: boolean
}) {
  const available = useRef(false)
  useLayoutEffect(() => {
    available.current = !paused
    return () => { available.current = false }
  }, [paused])
  const countdown = useInterruptCountdown(paused ? null : interruptDeadlineMs(block.createdAt, block.timeoutSeconds))
  // Empty answers arrays recreated by a provider snapshot must not reset the draft.
  const controller = useComposerUserInput({ ...block, answers: undefined }, async (_, action) => {
    const provider = getProvider()
    if (action.kind !== 'submit' || !available.current || submitting.has(block.requestId) || !provider.submitUserInputResponse) throw new Error()
    submitting.add(block.requestId)
    try {
      if (!await canvasThread(root, threadId) || !available.current || getProvider() !== provider) throw new Error()
      const fresh = await provider.getThreadDetail(threadId)
      const matches = pendingRequests(fresh.blocks, fresh.activeTurn?.id)
      const ask = matches[0]
      if (!available.current || matches.length !== 1 || ask?.kind !== 'user_input' ||
        answerKey(ask, fresh.activeTurn?.id) !== identity || getProvider() !== provider) throw new Error()
      await provider.submitUserInputResponse(block.requestId, action.answers)
    } catch {
      throw new Error('Check request in Code')
    } finally {
      submitting.delete(block.requestId)
      if (available.current) refresh()
    }
  })
  const q = controller.currentQuestion
  if (paused) return null
  if (!q || !getProvider().submitUserInputResponse || countdown.kind === 'deciding') return fallback
  return <div className="ic-activity-answer" role="group" aria-label={zh ? '回答问题' : 'Answer question'}>
    {controller.total > 1 && controller.questions.map((question, index) => <button type="button" key={question.id}
      aria-pressed={index === controller.index} onClick={() => controller.goToIndex(index)}>
      {index + 1}{controller.isAnswered(question.id) ? ' ✓' : ''}</button>)}
    {countdown.kind === 'counting' && <small>{countdown.seconds}s</small>}
    {q.header && q.header !== 'Input' && <small>{q.header}</small>}
    <strong>{q.question}</strong>
    {q.selectionMode === 'multiple' && <small>{zh ? '可多选' : 'Select multiple'} · {questionMinSelections(q)}–{questionMaxSelections(q) ?? q.options.length}</small>}
    {q.options.map(option => <button key={option.label} type="button" className="ic-activity-option"
      disabled={controller.submitting || controller.isOptionDisabled(q, option)} aria-pressed={controller.isSelected(q.id, option.label)}
      onClick={() => controller.chooseOption(q, option)}>{option.label}{option.recommended && (zh ? ' · 推荐' : ' · Recommended')}
      {option.description && <small>{option.description}</small>}</button>)}
    <textarea rows={1} aria-label={zh ? '你的回答' : 'Your answer'} placeholder={zh ? '输入回答…' : 'Type an answer…'}
      disabled={controller.submitting || controller.isFreeTextDisabled(q)} value={controller.typedText(q.id)}
      onChange={event => controller.setTypedText(q, event.currentTarget.value)} />
    {controller.error != null && <div role="alert">{zh ? '提交未确认，请在 Code 中检查。' : 'Submission unconfirmed. Check in Code.'}</div>}
    <button type="button" className="ic-activity-submit" disabled={!controller.canConfirmCurrentQuestion || controller.submitting}
      onClick={controller.confirmCurrentQuestion}>{controller.canSubmit ? (zh ? '提交回答' : 'Submit answer') : (zh ? '下一题' : 'Next')}</button>
    {fallback}
  </div>
}
