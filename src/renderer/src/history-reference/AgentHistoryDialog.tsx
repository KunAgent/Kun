import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { useChatStore } from '../store/chat-store'
import { composerDraftFor, updateDraftField } from '../store/composer-drafts'
import { openTerminal } from '../components/terminal/terminal-open'
import { historyRequest } from './history-reference-api'
import { resumeCommand } from './resume-command'

import { NativeForkActions, nativeCli, remoteClient, type ForkEvidence } from './NativeForkActions'

type Row = ForkEvidence & {
  nativeKey?: string
  title: string; updatedAt?: string
  key?: string; model?: string; branch?: string; excerpt?: string; canResume?: boolean
}
const sources = [['pi', 'Pi'], ['omp', 'oh-my-pi'], ['cursor-cli', 'Cursor CLI'], ['gemini-cli', 'Gemini CLI'], ['qwen-code', 'Qwen Code'], ['copilot', 'GitHub Copilot']]
const button = 'rounded-lg border border-ds-border-muted bg-ds-card px-3 py-2 text-sm hover:bg-ds-hover disabled:opacity-50'

export function TerminalResumeActions({ harnessId, sessionId, workspace, onClose, nativeBinding = false }: {
  harnessId: string; sessionId: string; workspace: string; onClose: () => void; nativeBinding?: boolean
}) {
  const { t } = useTranslation('common')
  const [notice, setNotice] = useState('')
  const command = resumeCommand(harnessId, sessionId, false, nativeBinding)
  const fork = resumeCommand(harnessId, sessionId, true)
  if (!command) return nativeBinding ? <p role="status">{t('agentHistoryNoBinding')}</p> : null
  function prefill(value: string) {
    openTerminal({ prefill: value, cwd: workspace || undefined, title: harnessId })
    onClose()
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setNotice(t('agentHistoryCopied'))
    } catch { setNotice(t('agentHistoryCopyFailed')) }
  }
  return <div className="grid gap-2">
    <code className="select-text break-all text-xs">{command}</code>
    <div className="flex flex-wrap items-center gap-2">
      <button className={button} onClick={() => prefill(command)}>{t('agentHistoryTerminal')}</button>
      {fork && <button className={button} onClick={() => prefill(fork)}>{t('agentHistoryFork')}</button>}
      <button className={button} onClick={() => void copy(command)}>{t('agentHistoryCopy')}</button>
      <span role="status" className="text-xs">{notice}</span>
    </div>
  </div>
}

export function AgentHistoryDialog({ workspace, threadId, onClose, onCreated, onReferences, startCurrent }: {
  startCurrent?: boolean
  workspace: string; threadId: string | null; onClose: () => void; onCreated: (id: string) => void; onReferences?: () => void
}) {
  const { t } = useTranslation('common')
  const dialog = useRef<HTMLDialogElement>(null)
  const [source, setSource] = useState(startCurrent && threadId ? 'current' : '')
  const [currentOnly, setCurrentOnly] = useState(Boolean(workspace))
  const [rows, setRows] = useState<Row[]>([])
  const [row, setRow] = useState<Row>()
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    setRows([]); setRow(undefined); setNote(''); setQuery('')
    if ((nativeCli(source) || source === 'current') && remoteClient()) {
      setNote(t('agentHistoryProfile')); setLoading(false); return
    }
    if (!source || (source === 'current' && !threadId) || ((source === 'acp' || nativeCli(source)) && !workspace)) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    const signal = controller.signal
    setLoading(true)
    type Results = { sessions: Row[]; failed?: number; skipped?: number; blocked?: string }
    const result: Promise<Results> = source === 'current'
      ? historyRequest<Row>('/v1/agent-history/terminal', { threadId, ...(workspace && { workspace }) }, signal)
        .then(item => ({ sessions: [{ ...item, title: t('agentHistoryCurrent') }], skipped: 0, failed: 0 }))
      : historyRequest<Results>('/v1/agent-history/discover', {
        source, workspace: nativeCli(source) || source === 'acp' || currentOnly ? workspace : ''
      }, signal)
    void result.then(data => {
      if (signal.aborted) return
      const items = data.sessions.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      setRows(items); setRow(items[0])
      if (data.blocked) setNote(data.blocked === 'labs' ? t('agentHistoryLabs') : t('agentHistoryProfile'))
      else if (data.failed || data.skipped) setNote(t('agentHistoryPartial'))
      else if (!items.length && nativeCli(source)) setNote(t('agentHistoryLocalEmpty'))
      else if (!items.length) setNote(t('agentHistoryEmpty'))
    }).catch((error: Error) => {
      if (!signal.aborted) setNote(source === 'current' ? t('agentHistoryNoBinding') : nativeCli(source) ? t('agentHistoryProfile') : error.message)
    }).finally(() => { if (!signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [source, currentOnly, workspace, threadId, revision, t])

  async function branch(item: Row) {
    const current = () => dialog.current?.open && useChatStore.getState().workspaceRoot === workspace &&
      useChatStore.getState().activeThreadId === threadId && !remoteClient()
    if (busy || !item.nativeKey || item.workspace !== workspace || source !== item.harnessId || !current()) return
    setBusy(true); setNote('')
    try {
      const result = await historyRequest<{ threadId: string }>('/v1/agent-history/continue', { nativeKey: item.nativeKey, workspace })
      if (!current()) return
      await useChatStore.getState().refreshThreads()
      if (current() && result.threadId) onCreated(result.threadId)
    } catch {
      if (!current()) return
      setRows([]); setRow(undefined); setNote(t('agentHistoryChanged'))
    }
    finally { setBusy(false) }
  }

  async function continueInChat(item: Row, useOriginal: boolean) {
    if (nativeCli(item.harnessId) || busy || !workspace || (!item.key && !item.excerpt)) return
    setBusy(true); setNote('')
    try {
      const chat = useChatStore.getState()
      const active = chat.threads.find(thread => thread.id === chat.activeThreadId)
      const harnessId = useOriginal ? item.harnessId : chat.composerHarnessId || active?.harnessId || 'kun'
      const mode = chat.composerCredentialMode
      const currentMode = mode === 'native-login' || mode === 'kun-gateway' || mode === 'provider' ? mode : undefined
      const stillHere = () => dialog.current?.open === true && useChatStore.getState().workspaceRoot === workspace
      const id = await chat.createThread({ workspaceRoot: workspace, forceNew: true, harnessId,
        historySelection: item.key ?? JSON.stringify([item.harnessId, item.sessionId, item.updatedAt]),
        ...(item.key && { resumeNativeHistory: true }),
        ...(useOriginal ? { credentialMode: 'native-login' as const } : {
          model: chat.composerModel, credentialMode: currentMode,
          ...(currentMode !== 'native-login' && { providerId: chat.composerProviderId }),
          ...(currentMode === 'kun-gateway' && { gatewayBinding: chat.composerGatewayBinding }),
          ...(harnessId === 'kun' && { agentId: chat.composerAgentId })
        }),
        activationGuard: () => stillHere() && useChatStore.getState().activeThreadId === chat.activeThreadId })
      if (!id) throw new Error(t('agentHistoryCreateFailed'))
      if (!stillHere() || useChatStore.getState().activeThreadId !== id) return
      if (item.key) {
        // Reserve before awaiting the response. If the response is lost the runtime
        // may already own this selection; it must not be recycled as a blank thread.
        updateDraftField(composerDraftFor(`thread:${id}`), 'nativeHistorySelected', true)
        await historyRequest('/v1/agent-history/continue', { threadId: id, key: item.key })
      } else {
        const draft = composerDraftFor(`thread:${id}`)
        const quote = item.excerpt!.split(/\r\n?|\n|\u2028|\u2029/).map(line => `> ${line}`).join('\n')
        updateDraftField(draft, 'text', current => `${current}${current ? '\n\n' : ''}${t('agentHistoryContext')}\n${quote}\n\n`)
      }
      if (stillHere() && useChatStore.getState().activeThreadId === id) onCreated(id)
    } catch (error) { setNote(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  const visible = rows.filter(r => [r.title, r.harnessId, r.model, r.branch, r.workspace, r.sessionId].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const selected = row && visible.includes(row) ? row : visible[0]
  return createPortal(<dialog ref={dialog} aria-labelledby="agent-history-title" onCancel={event => { event.preventDefault(); if (!busy) onClose() }}
    className="m-auto max-h-[90vh] w-[min(920px,94vw)] overflow-auto rounded-2xl border border-ds-border-muted bg-ds-elevated p-5 text-ds-ink shadow-2xl backdrop:bg-black/40">
    <header className="mb-3 flex items-center justify-between gap-4"><h2 id="agent-history-title" className="text-lg font-semibold">{t('agentHistoryTitle')}</h2>
      <button disabled={busy} aria-label={t('close')} className="p-2" onClick={onClose}><X size={18} /></button></header>
    <p className="mb-3 text-sm text-ds-muted">{t('agentHistoryHint')}</p>
    <div className="flex flex-wrap items-center gap-2">
      <select className={button} disabled={busy} aria-label={t('historySourceLabel')} value={source} onChange={e => setSource(e.target.value)}>
        <option value="" disabled>{t('historySourceLabel')}</option>
        {threadId && <option value="current">{t('agentHistoryCurrent')}</option>}
        <option value="codex" disabled={!workspace}>Codex CLI → Kun</option>
        <option value="claude-code" disabled={!workspace}>Claude Code → Kun</option>
        <option value="acp" disabled={!workspace}>{t('agentHistoryConnected')}</option>
        {sources.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      {source && source !== 'current' && <>
        <input type="search" value={query} onChange={e => setQuery(e.target.value)} className={button} placeholder={t('codexHistorySearch')} aria-label={t('codexHistorySearch')} />
        {!nativeCli(source) && source !== 'acp' && <label className="text-sm"><input type="checkbox" checked={currentOnly} disabled={!workspace || busy} onChange={e => setCurrentOnly(e.target.checked)} /> {t('codexHistoryCurrentProject')}</label>}
        <button className={button} disabled={busy || loading} onClick={() => refresh(n => n + 1)}>{t('agentHistoryRefresh')}</button>
      </>}
      {source === 'current' && <button className={button} disabled={busy || loading} onClick={() => refresh(n => n + 1)}>{t('agentHistoryRefresh')}</button>}
      {onReferences ? <button disabled={busy} className={button} onClick={onReferences}>{t('codexHistoryCreate')} · Codex / Claude / OpenCode</button> : !source && <span className="text-xs text-ds-muted">{t('agentHistoryLabs')}</span>}
    </div>
    <div role="status" className="my-3 text-sm text-ds-muted">{loading ? t('agentHistoryLoading') : note || (rows.length && !visible.length ? t('agentHistoryEmpty') : '')}</div>
    {selected && <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
      <div className="max-h-[48vh] overflow-auto">{visible.map((item, i) => <button key={item.key ?? `${item.sessionId}:${i}`} onClick={() => setRow(item)} disabled={busy}
        aria-pressed={selected === item} className={`block w-full rounded-lg p-3 text-left text-sm ${selected === item ? 'bg-ds-card' : 'hover:bg-ds-hover'}`}>
        <span className="block truncate font-medium">{item.title}</span><span className="text-xs text-ds-muted">{item.harnessId} · {item.updatedAt?.slice(0, 10)}</span>
      </button>)}</div>
      <fieldset disabled={busy} className="grid min-w-0 content-start gap-3 break-words text-sm">
        <strong>{selected.title}</strong>
        <p className="select-text break-all text-xs text-ds-muted">{[selected.workspace || workspace, selected.model, selected.branch].filter(Boolean).join(' · ')}</p>
        {selected.excerpt && <pre className="max-h-[28vh] select-text overflow-auto whitespace-pre-wrap rounded-lg bg-ds-card p-3 font-sans text-xs">{selected.excerpt}</pre>}
        {nativeCli(source) && selected.nativeKey && <>
          <code className="select-text break-all text-xs">{selected.sessionId}</code>
          <p className="text-xs text-ds-muted">{t('agentHistoryBranchHint')}</p>
          <button className={button} disabled={!workspace || selected.workspace !== workspace || selected.harnessId !== source}
            onClick={() => void branch(selected)}>{t('agentHistoryBranch')}</button>
        </>}
        {!nativeCli(selected.harnessId) && (selected.key || selected.excerpt) && <>
          <p className="text-xs text-ds-muted">{selected.key ? t('agentHistoryNativeHint') : t('agentHistoryPortableHint')} {workspace}</p>
          <div className="flex flex-wrap gap-2"><button disabled={!workspace} className={button} onClick={() => void continueInChat(selected, true)}>{selected.key ? t('agentHistoryNative') : t('agentHistoryDraft')}</button>
            {selected.excerpt && <button className={button} disabled={!workspace} onClick={() => void continueInChat(selected, false)}>{t('agentHistoryHandoff')}</button>}
          </div>
        </>}
        {source === 'current' && threadId && nativeCli(selected.harnessId) &&
          <NativeForkActions key={selected.revision} item={selected} threadId={threadId} workspace={workspace} onClose={onClose} button={button} />}
        {!nativeCli(selected.harnessId) && selected.canResume !== false && (source === 'current' || !selected.workspace || selected.workspace === workspace) &&
          <TerminalResumeActions key={selected.sessionId} harnessId={selected.harnessId} sessionId={selected.sessionId}
            workspace={source === 'current' ? selected.workspace || workspace : workspace} nativeBinding={source === 'current'} onClose={onClose} />}
      </fieldset>
    </div>}
  </dialog>, document.body)
}
