import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Check, Clock3, Info, LoaderCircle, X } from 'lucide-react'
import { useChatStore } from '../../store/chat-store'
import { subscribeQuotaFailures } from '../../store/quota-handoff-events'
import { createQuotaRecovery, type RecoveryNotice } from './quota-handoff-runtime'
import type { ComposerSourcePickerProps } from './composer-source-types'
import { HandoffReviewEditor } from './HandoffReviewEditor'
import { openReview, reviewText } from './handoff-review'
import './quota-handoff.css'

function ReviewSummary({ notice, zh }: { notice: RecoveryNotice; zh: boolean }) {
  const modal = useRef<HTMLDialogElement>(null)
  // Notices are single-use grants; even two identical labels/models can denote different accounts.
  const [review, edit] = useState(() => ({ notice, draft: openReview(notice.summary ?? '') }))
  if (review.notice !== notice) edit({ notice, draft: openReview(notice.summary ?? '') })
  const summary = reviewText(review.draft, zh)
  const title = zh ? `交给 ${notice.to} 继续？` : `Continue with ${notice.to}?`
  useLayoutEffect(() => {
    const dialog = modal.current!
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
    return () => dialog.close?.()
  }, [])
  return <dialog className="qh-review ds-no-drag" aria-label={title} ref={modal}
    onCancel={(event) => { event.preventDefault(); notice.dismiss() }} onKeyDown={(e) => e.stopPropagation()}>
    <header className="ds-src-head"><strong>{title}</strong>
      <button type="button" aria-label={zh ? '关闭' : 'Close'} onClick={notice.dismiss}><X size={16} /></button>
    </header>
    <div className="qh-review-body">
      <div className="qh-line">{notice.from}<ArrowRight size={15} /><strong>{notice.to} · {notice.model}</strong></div>
      <p>{zh ? '当前额度已用完。确认后将在同一工作区新建会话，只发送下面的摘要，不转发原对话或附件。' : 'Quota exhausted. Start a new chat in this workspace with just the summary below, not the conversation or its attachments.'}</p>
      <HandoffReviewEditor draft={review.draft} edit={draft => edit({ notice, draft })} zh={zh} />
    </div>
    <footer className="ds-src-foot"><button type="button" onClick={notice.dismiss}>{zh ? '暂停任务' : 'Pause task'}</button>
      <button type="button" className="ds-src-primary" disabled={!summary || !notice.confirm} onClick={() => notice.confirm?.(summary)}>
        {zh ? '确认交接' : 'Confirm handoff'}</button></footer>
  </dialog>
}

/** Outside the keyed picker: changing model or closing settings must not
 * destroy the continuation that is waiting for runtime admission. */
export function QuotaRecovery(props: Pick<ComposerSourcePickerProps, 'currentId' | 'sources' | 'model'>) {
  const { i18n } = useTranslation('common')
  const zh = i18n.language?.startsWith('zh') ?? false
  const [notice, notify] = useState<RecoveryNotice | null>(null)
  const latest = useRef({ ...props, zh })
  const [controller] = useState(() => createQuotaRecovery({
    get: useChatStore.getState, catalog: () => latest.current, notify
  }))
  useLayoutEffect(() => {
    latest.current = { ...props, zh }
    controller.check()
  })
  useLayoutEffect(() => {
    const unsubscribe = subscribeQuotaFailures(controller.start)
    const stop = useChatStore.subscribe((state, previous) => {
      if (state.busy !== previous.busy || state.activeThreadId !== previous.activeThreadId ||
        state.lastSettledTurnId !== previous.lastSettledTurnId || state.queuedMessages !== previous.queuedMessages ||
        state.composerExecutionSettings !== previous.composerExecutionSettings ||
        state.route !== previous.route || state.runtimeConnection !== previous.runtimeConnection) controller.check()
    })
    window.addEventListener('storage', controller.check)
    window.addEventListener('kun:quota-order', controller.check)
    return () => {
      unsubscribe(); stop(); controller.cancel()
      window.removeEventListener('storage', controller.check)
      window.removeEventListener('kun:quota-order', controller.check)
    }
  }, [controller])
  useEffect(() => {
    if (!notice || ['waiting', 'confirm', 'checking', 'unknown', 'manual'].includes(notice.kind)) return
    const timer = window.setTimeout(notice.dismiss, notice.kind === 'sent' ? 5000 : 10000)
    return () => window.clearTimeout(timer)
  }, [notice])
  if (!notice) return null
  if (notice.kind === 'confirm') return createPortal(<ReviewSummary key={JSON.stringify([notice.to, notice.model])} notice={notice} zh={zh} />, document.body)
  const waiting = notice.kind === 'waiting' || notice.kind === 'checking'
  const label = waiting ? (zh ? '停止切换' : 'Stop switching') : (zh ? '关闭' : 'Dismiss')
  const text = {
    checking: zh ? '额度已用完，正在检查备用额度…' : 'Quota exhausted. Checking backups…',
    background: zh ? '已在后台监控原账号。恢复后在侧栏提醒，不会自动执行。' : 'Monitoring the original account. We’ll notify you in the sidebar, not restart the task.',
    paused: zh ? '额度已用完，任务已暂停。' : 'Quota exhausted. Task paused.',
    manual: zh ? '仍无法核实额度。已停止轮询，手动继续将尝试一次。' : 'Still unverified. Polling stopped. Continue manually to try once.',
    unknown: zh ? `无法确认 ${notice.to} 是否已受理，请核对会话。未自动重发。` : `Check the conversation with ${notice.to}. Admission uncertain; not resent.`,
    failed: zh ? '未能切换，请检查来源和会话状态。' : 'Could not switch. Check the source and conversation.',
    waiting: zh ? '等待额度恢复。请保持当前会话打开。' : 'Waiting for quota to reset. Keep this chat open.',
    sent: zh ? `已由 ${notice.to} 继续` : `Continuing with ${notice.to}`
  }[notice.kind]
  const Icon = notice.kind === 'checking' ? LoaderCircle : notice.kind === 'waiting' ? Clock3 : notice.kind === 'sent' ? Check : Info
  return createPortal(<div className="qh-notice ds-no-drag" role="status">
    <Icon size={17} className={notice.kind === 'checking' ? 'ds-src-spin' : ''} />
    <span><strong>{notice.from}</strong> · {text}</span>
    {notice.resume && <button type="button" onClick={notice.resume}>{zh ? '手动继续' : 'Continue once'}</button>}
    <button type="button" aria-label={label} onClick={notice.dismiss}>{waiting ? label : <X size={15} />}</button>
  </div>, document.body)
}
