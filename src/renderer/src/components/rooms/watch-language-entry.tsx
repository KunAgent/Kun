import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, X } from 'lucide-react'
import { KUN_DEFAULT_AGENT_ID, type Room, type SendRoomMessage, type WatchEntry } from '@shared/rooms-api'
import i18n from '../../i18n'
import {
  defaultManagedUntil, defaultWatchUntil, isActiveWatch, openSessionWatch, postWatch, publishWatchCounts, readWatch,
  resolveWatchRoom, useWatchStore, watchAvailable, watchDecision, type WatchIntent
} from './session-watch'
import { parseWatchPicker, parseWatchRequest, watchMatches, type WatchPicker, type WatchRequest } from './watch-language'
import './watch-language.css'

const text = (zh: string, en: string) => i18n.language.startsWith('zh') ? zh : en
const unavailable = () => new Error(text('暂时无法确认跟进状态，请先在自动跟进中核对。', 'I couldn’t confirm the status. Check Session watch before retrying.'))
const clarify = () => new Error(text('有会话名称不够明确。请补充完整标题，或一次指定一条。', 'Please use full session titles or name one session at a time.'))

type Receipt = { entry: WatchEntry } | { body: string }

async function handleWatch(roomId: string, message: SendRoomMessage, request: WatchRequest | WatchPicker, signal: AbortSignal): Promise<Receipt | undefined> {
  const check = () => { if (signal.aborted || !watchAvailable()) throw unavailable() }
  const until = 'pick' in request ? defaultManagedUntil() : request.until ?? (request.topics.every(t => t.target === 'auto') ? defaultManagedUntil() : defaultWatchUntil())
  if (!until) throw new Error(text('请指定未来 24 小时内的一个截止时间，例如“到今晚九点”。', 'Use one deadline within the next 24 hours, e.g. “until 9 pm tonight”.'))
  await resolveWatchRoom(roomId)
  check()
  const { entries, candidates } = await readWatch(roomId, signal, true)
  check()
  const active = entries.filter(isActiveWatch)
  if ('pick' in request) {
    const selections = candidates.filter(c => !c.observeOnly && !active.some(e => e.threadId === c.threadId))
      .map(({ threadId, turnId }) => ({ threadId, turnId, target: 'auto' as const, ...(request.requireReview ? { requireReview: true } : {}) }))
    if (!selections.length) throw new Error(text('暂无可以新托管的 Code 会话。', 'No new Code sessions are available for follow-up.'))
    openSessionWatch({ roomId, draft: { pick: request.pick, selections, until } })
    return { body: message.body }
  }
  // A running entry may already have fallen outside the recent candidate list.
  const available = [...candidates, ...active.filter(e => !candidates.some(c => c.threadId === e.threadId))]
  const draft: NonNullable<WatchIntent['draft']> = { selections: [], until }
  for (const { name, target, requireReview } of request.topics) {
    const matches = watchMatches(name, available)
    if (!matches.length) throw new Error(text(`没找到「${name}」对应的 Code 会话。请补充标题关键词。`, `I couldn’t find a Code session for “${name}”. Try more words from its title.`))
    if (matches.length > 1) {
      // The panel supports one radio group, not mixed alternative groups.
      if (request.topics.length !== 1) throw clarify()
      draft.ambiguous = true
    }
    for (const { threadId, turnId, observeOnly, observeReason } of matches) {
      const existing = active.find(e => e.threadId === threadId)
      if (existing) {
        if (draft.ambiguous) throw clarify()
        if (request.topics.length === 1) {
          openSessionWatch({ roomId, entryId: existing.id })
          return
        }
        continue // Already watched: never change its target or deadline.
      }
      if (observeOnly && target !== 'notify') {
        const why = observeReason ? i18n.t(`watch.restrictions.${observeReason}`, { ns: 'common' })
          : text('受限会话不能自动验收。', 'This session cannot be reviewed automatically.')
        throw new Error(why + text('若只需要结束提醒，请明确说“结束时提醒我”。', ' Say “only notify me when done” for a reminder.'))
      }
      if (draft.selections.some(s => s.threadId === threadId)) throw clarify()
      draft.selections.push({ threadId, turnId, target, ...(requireReview ? { requireReview } : {}) })
    }
  }
  if (request.topics.length > 1 || draft.ambiguous) {
    if (!draft.selections.length) { openSessionWatch({ roomId }); return }
    openSessionWatch({ roomId, draft })
    return { body: message.body }
  }
  if (active.length >= 12) throw new Error(text('已有 12 条跟进，请先结束一条。', 'Already watching 12 sessions. Stop one first.'))
  const selection = draft.selections[0]
  // Acknowledgements don't include entry IDs. Reconcile once, including on a
  // lost response. Don't offer to undo someone else's concurrent start.
  let confirmed = false
  try {
    await postWatch(roomId, { action: 'start', clientRequestId: message.clientRequestId, until,
      selections: [selection], autoAnswer: false, autoRevise: false })
    confirmed = true
  } catch { /* Never automatically resubmit or forward the message to chat. */ }
  check()
  const latest = await readWatch(roomId, signal).catch(() => { throw unavailable() })
  check()
  publishWatchCounts(roomId, latest.entries)
  const created = latest.entries.filter(e => e.threadId === selection.threadId && !entries.some(old => old.id === e.id))
  if (!created.length) throw unavailable()
  const entry = created.find(isActiveWatch) ?? created[0]
  if (!confirmed || created.length !== 1 || !isActiveWatch(entry) || entry.turnId !== selection.turnId || entry.target !== selection.target ||
      !!entry.requireReview !== !!selection.requireReview || entry.until !== until) {
    openSessionWatch({ roomId, entryId: entry.id })
    return
  }
  return { entry }
}

/** Return undefined synchronously for ordinary messages. A rejected command
 * keeps RoomComposer's original draft and retry identity intact. */
export function useWatchLanguage(room: Room | null, external: boolean) {
  const member = room?.members.find(m => m.id === room.defaultMemberId)
  const roomId = watchAvailable() && !external && room?.conversationKind === 'user_agent' && !room.project &&
    !room.archivedAt && !room.deletedAt && member?.enabled && !member.removedAt &&
    member.participantAgentId === KUN_DEFAULT_AGENT_ID ? room.id : undefined
  const [receipt, setReceipt] = useState<Receipt>()
  const pending = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    setReceipt(undefined)
    return () => { pending.current?.abort(); pending.current = null }
  }, [roomId, room?.privateEpoch, room?.privateWorkspace])
  const send = (message: SendRoomMessage, attachments?: readonly unknown[]) => {
    if (!roomId || !watchAvailable() || message.executionIntent !== 'auto' || attachments?.length || message.attachmentIds.length ||
        message.references?.length || message.replyToMessageId || message.rootRequestId || message.taskId || message.repositoryId ||
        message.mentionMemberIds.length || message.executionAgentId || message.designatedAgentIds?.length || message.pollInvitation) return
    const request = parseWatchPicker(message.body) ?? parseWatchRequest(message.body)
    if (!request) return
    if (pending.current) return Promise.reject(unavailable())
    const controller = new AbortController()
    pending.current = controller
    return handleWatch(roomId, message, request, controller.signal).then(result => {
      if (result && !controller.signal.aborted) setReceipt(result)
    }).finally(() => { if (pending.current === controller) pending.current = null })
  }
  return { send, receipt: roomId && receipt ? <WatchReceipt key={'entry' in receipt ? receipt.entry.id : 'draft'}
    roomId={roomId} receipt={receipt} dismiss={() => setReceipt(undefined)} /> : null }
}

function WatchReceipt({ roomId, receipt, dismiss }: { roomId: string; receipt: Receipt; dismiss: () => void }) {
  const { i18n } = useTranslation('common')
  const [busy, setBusy] = useState(false)
  const [undone, setUndone] = useState(false)
  const [error, setError] = useState('')
  const original = 'entry' in receipt ? receipt.entry : undefined
  const latest = useWatchStore(state => original && state.counts?.roomId === roomId
    ? state.counts.entries?.find(e => e.id === original.id && e.batchId === original.batchId) : undefined)
  const entry = latest ?? original
  const undo = async () => {
    if (!entry || busy || !watchAvailable()) return
    setBusy(true)
    setError('')
    try {
      await resolveWatchRoom(roomId)
      const { entries } = await readWatch(roomId, new AbortController().signal)
      const fresh = entries.find(e => e.id === entry.id && e.batchId === entry.batchId && e.threadId === entry.threadId)
      const stop = fresh && watchDecision(fresh, 'stop')
      if (!stop || !watchAvailable()) throw unavailable()
      await postWatch(roomId, stop)
      setUndone(true)
    } catch { setError(unavailable().message) } finally { setBusy(false) }
  }
  return <div className="watch-language"><section role="status">
    <header><CheckCircle2 size={16} aria-hidden="true" /><strong>{entry?.title ?? text('跟进草稿', 'Watch draft')}</strong>
      <button type="button" aria-label={text('关闭回执', 'Dismiss receipt')} disabled={busy} onClick={dismiss}><X size={15} /></button></header>
    {'body' in receipt ? <footer><span>{text('确认后才会开始跟进。', 'Only confirmed selections will start.')}</span>
      <button type="button" onClick={() => {
        window.dispatchEvent(new CustomEvent('kun-room-proposal-draft', { detail: { roomId, body: receipt.body } }))
        dismiss()
      }}>{text('放回输入框', 'Restore message')}</button></footer> : undone ?
      <p>{text('已撤销本次跟进，不会中断原会话。', 'Watch canceled. The original session is unaffected.')}</p> : entry && <>
        <p>{!isActiveWatch(entry) || entry.status !== 'running' || entry.target !== original?.target ? entry.summary :
          entry.target === 'notify' ? text('已加入跟进。结束时我会提醒你，不做验收。', 'I’ll only notify you when it ends, without reviewing it.') :
          entry.target === 'inspect' ? text('我会对照原要求检查遗漏，不让原会话续跑。', 'I’ll check for omissions against the original request without continuing the session.') :
          entry.requireReview || entry.brief?.mode === 'review' ? text('我会先审稿并跟进修改，等你确认后再实现。', 'I’ll review the design and follow up on gaps, then wait for your approval before implementation.') :
          entry.brief?.mode === 'design' ? text('我会核对设计稿并跟进修改，交稿后告诉你，不开始开发。', 'I’ll review and follow up on the design, then report back without starting development.') :
            text('我会替你处理普通问题，在原授权内推进并验收。完成或需要你决定时再告诉你。', 'I’ll handle routine decisions, follow through and verify within the original scope. I’ll report back on delivery or when I need your approval.')}</p>
        {entry.target !== 'notify' && (entry.criteria?.length ?
          <details open><summary>{text('我会怎么验', 'What I’ll check')}</summary>
            {entry.criteria.map((item, index) => <p key={index}>{item.text}</p>)}</details> :
          entry.requirement && <details><summary>{text('原要求', 'Original request')}</summary>{entry.requirement}</details>)}
        <footer><span>{text('最晚到 ', 'Until ')}{new Date(entry.until).toLocaleString(i18n.language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
          {isActiveWatch(entry) && <button type="button" disabled={busy} onClick={() => void undo()}>{text('撤销跟进', 'Undo watch')}</button>}
          <button type="button" onClick={() => openSessionWatch({ roomId, entryId: entry.id })}>{text('查看跟进', 'View watch')}</button></footer>
        {error && <p role="alert">{error}</p>}
      </>}
  </section></div>
}
