import { useEffect, useState, type ReactElement } from 'react'
import type { CanvasBrowserState } from '@shared/canvas-browser'
import { getProvider } from '../../agent/registry'
import { createPortal } from 'react-dom'
import { cardName, Sheet } from './canvas-controls'
import { canvasEditReview, type ApprovalBlock } from './canvas-edit-review'
import { useConnections } from './canvas-connections'
import type { Board } from './canvas-model'

// Both review paths use the same protected Code approval. Neither approval
// substitutes for the main process's separate decision on a live page action.
export function ToolApproval({ block, root, session, zh, refresh, fallback }: {
  block: ApprovalBlock; root: string; session: string; zh: boolean; refresh: () => void; fallback: ReactElement
}): ReactElement {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  const edit = canvasEditReview(block, root)
  if (!edit && (block.toolName !== 'browser_use' || block.action?.permissionOptions?.length)) return fallback
  async function decide(allow: boolean): Promise<void> {
    if (pending) return
    setPending(true)
    try {
      const provider = getProvider()
      if (!provider.submitApprovalDecision) throw new Error('Unavailable')
      const result = await provider.submitApprovalDecision(block.approvalId, allow ? 'allow' : 'deny', true)
      if (result === 'cancelled') throw new Error('Approval changed')
      refresh()
    } catch { setPending(false); setError(true); refresh() }
  }
  if (error) return <><div role="alert">{zh ? '审批未完成，请在 Code 中查看。' : 'Check the approval in Code.'}</div>{fallback}</>
  const actions = <>
    <button data-kun-deny disabled={pending} onClick={e => { if (e.isTrusted) void decide(false) }}>{zh ? '拒绝' : 'Deny'}</button>
    <button data-kun-allow className={edit ? 'ic-primary' : undefined} disabled={pending}
      onClick={e => { if (e.isTrusted) void decide(true) }}>
      {edit ? (zh ? '仅允许此次修改' : 'Allow this edit once') : (zh ? '允许此次工具请求' : 'Allow tool once')}</button>
  </>
  if (!edit) return <div className="ic-approval" role="group" aria-label="Browser Use"><span>{block.summary}</span>{actions}</div>
  // The sheet stays in the unscaled canvas shell, but belongs to this approval:
  // unmounting the card, ending access or replacing the request closes it.
  return <>
    <button type="button" className="canvas-agent-wait" data-review-edit disabled={pending}
      onClick={e => setPanel(e.currentTarget.closest<HTMLElement>('.ic-shell'))}>
      {zh ? '查看文件改动' : 'Review file edit'} <bdi>{edit.path}</bdi>
    </button>
    {panel && createPortal(<Sheet title={zh ? '确认文件修改' : 'Review file edit'} close={() => setPanel(null)}>
      <p><bdi>{session}</bdi> · <bdi>{root}</bdi></p>
      <div className="ic-edit-diff">
        <strong><bdi>{edit.path}</bdi></strong>
        {edit.diffs.map((diff, index) => <section key={index}>
          <pre data-before>{diff.oldText}</pre>
          <pre data-after>{diff.newText || (zh ? '（删除此段）' : '(Remove this text)')}</pre>
        </section>)}
      </div>
      <p>{zh ? '仅修改以上文件。此操作不会授予页面点击权限。' : 'Only this file will be edited. This does not authorize a page click.'}</p>
      <div className="ic-actions">{actions}</div>
    </Sheet>, panel)}
  </>
}

export function CanvasConsent({ board, zh }: { board: Board; zh: boolean }): ReactElement | null {
  const { states } = useConnections()
  const state = states.find(s => s.phase === 'confirm' && s.approval)
  return state?.approval ? <Decision key={state.approval.decision} state={state} board={board} zh={zh} /> : null
}

function Decision({ state, board, zh }: { state: CanvasBrowserState; board: Board; zh: boolean }): ReactElement {
  const { sources, locate } = useConnections()
  const [busy, setBusy] = useState(false)
  const [visible, setVisible] = useState(false)
  const source = board.cards.find(c => c.id === state.card)
  const receiver = board.cards.find(c => c.id === state.receiver)
  const approval = state.approval!
  // Do not accept an offscreen click or one hidden by another card. This UI
  // check supplements, never replaces, guest-side occlusion and revision checks.
  function unobstructed(): boolean {
    const body = sources.get(state.card)?.element
    const el = body?.querySelector(approval.rect ? '.ic-control-target' : 'webview')
    if (!body || !el) return false
    const box = el.getBoundingClientRect()
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return !!hit && box.width > 0 && box.height > 0 && body.contains(hit) && !!hit.closest('webview')
  }
  useEffect(() => {
    const check = () => setVisible(unobstructed())
    check()
    const timer = setInterval(check, 250)
    return () => clearInterval(timer)
  })
  async function decide(allow: boolean): Promise<void> {
    if (busy || (allow && !unobstructed())) return
    setBusy(true)
    try {
      await window.kunGui.canvasBrowser({ op: 'decide', instance: state.instance, request: state.request,
        decision: approval.decision, allow })
    } finally { setBusy(false) }
  }
  return <aside className="ic-consent" role="group" aria-label={zh ? '确认页面操作' : 'Confirm page action'}>
    <div>
      <small>{receiver && cardName(receiver, zh, board.cards)} → {source && cardName(source, zh, board.cards)}</small>
      <span>{state.origin}</span>
      <strong>{approval.rect ? (zh ? '点击' : 'Click') : (zh ? '滚动' : 'Scroll')} · <bdi>{approval.label}</bdi></strong>
      <small>{zh ? '页面可能响应此动作。仅在确认目标和后果后允许。' : 'The page may react. Check the target and effects before allowing.'}</small>
    </div>
    <div className="ic-actions">
      <button data-deny-action disabled={busy} onClick={() => void decide(false)}>{zh ? '拒绝' : 'Deny'}</button>
      {!visible ? <button data-locate-action onClick={() => locate?.(state.card)}>{zh ? '定位目标' : 'Show target'}</button>
        : <button data-allow-action className="ic-primary" disabled={busy} onClick={e => { if (e.isTrusted) void decide(true) }}>
          {zh ? '仅允许这一次' : 'Allow once'}</button>}
    </div>
  </aside>
}
