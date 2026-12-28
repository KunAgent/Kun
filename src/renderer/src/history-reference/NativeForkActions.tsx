import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { openTerminal } from '../components/terminal/terminal-open'
import { useChatStore } from '../store/chat-store'
import { historyRequest } from './history-reference-api'
import { resumeCommand } from './resume-command'

export const nativeCli = (id: string) => id === 'codex' || id === 'claude-code'
export type ForkEvidence = { harnessId: string; sessionId: string; workspace?: string; forkOnly?: boolean; revision?: string }
export const remoteClient = () => typeof window !== 'undefined' && window.kunGui?.isRemoteWeb === true

/** Never offer in-place resume. Re-check the binding and frozen source at the point of use. */
export function NativeForkActions({ item, threadId, workspace, onClose, button }: {
  item: ForkEvidence; threadId: string; workspace: string; onClose: () => void; button: string
}) {
  const { t } = useTranslation('common')
  const [notice, setNotice] = useState('')
  const [checking, setChecking] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [item, threadId, workspace])
  if (invalid) return <p role="status">{t('agentHistoryChanged')}</p>
  const command = item.forkOnly === true && item.revision && item.workspace === workspace && workspace && !remoteClient() &&
    nativeCli(item.harnessId) && resumeCommand(item.harnessId, item.sessionId, true)
  if (!command) return <p role="status">{t('agentHistoryNoBinding')}</p>

  async function prepareFork(value: string, copy: boolean) {
    const current = () => {
      const state = useChatStore.getState()
      return !remoteClient() && state.activeThreadId === threadId && state.workspaceRoot === workspace && !state.busy
    }
    if (checking) return
    if (!current()) return setInvalid(true)
    const request = new AbortController()
    controller.current = request
    setChecking(true); setNotice('')
    try {
      const fresh = await historyRequest<ForkEvidence>('/v1/agent-history/terminal', { threadId, workspace }, request.signal)
      if (request.signal.aborted) return
      if (!current() || fresh.forkOnly !== true || fresh.revision !== item.revision || fresh.harnessId !== item.harnessId ||
          fresh.sessionId !== item.sessionId || fresh.workspace !== workspace) return setInvalid(true)
      if (copy) {
        try { await navigator.clipboard.writeText(value); setNotice(t('agentHistoryCopied')) }
        catch { setNotice(t('agentHistoryCopyFailed')) }
      } else {
        openTerminal({ prefill: value, cwd: workspace, title: item.harnessId })
        onClose()
      }
    } catch { if (!request.signal.aborted) setInvalid(true) }
    finally { if (!request.signal.aborted) setChecking(false) }
  }
  return <div className="grid gap-2">
    <p className="text-xs text-ds-muted">{t('agentHistoryForkHint')}</p>
    <code className="select-text break-all text-xs">{command}</code>
    <div className="flex flex-wrap gap-2">
      <button className={button} disabled={checking} onClick={() => void prepareFork(command, false)}>{t('agentHistoryFork')}</button>
      <button className={button} disabled={checking} onClick={() => void prepareFork(command, true)}>{t('agentHistoryCopy')}</button>
    </div>
    <span role="status" className="text-xs">{notice}</span>
  </div>
}
