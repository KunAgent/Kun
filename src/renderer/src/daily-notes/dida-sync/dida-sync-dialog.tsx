import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  AlertTriangle,
  Check,
  Copy,
  Eye,
  EyeOff,
  ExternalLink,
  KeyRound,
  Link2,
  ListChecks,
  LockKeyhole,
  Pause,
  Play,
  RefreshCw,
  Unlink,
  X
} from 'lucide-react'
import {
  DIDA_DEFAULT_REDIRECT_URI,
  type DidaAuthMode,
  type DidaRegion,
  type DidaRemoteDeletePolicy,
  type DidaSyncStatus
} from '@shared/daily-notes-dida365'
import type { DidaSyncController } from './use-dida-sync'
import './dida-sync.css'

type Props = {
  locale: string
  controller: DidaSyncController
  onClose: () => void
}

function didaCopy(locale: string) {
  const zh = locale.toLowerCase().startsWith('zh')
  return zh
    ? {
        title: '滴答清单 / TickTick 同步',
        close: '关闭',
        region: '服务区域',
        dida365: '滴答清单（中国版 dida365.com）',
        ticktick: 'TickTick（国际版 ticktick.com）',
        authMode: '连接方式',
        apiTokenTab: '个人 API 口令',
        oauthTab: '自建应用 OAuth 2.0',
        tokenLabel: 'API 口令',
        tokenPlaceholder: '粘贴 API 口令（Bearer Token）',
        tokenHint: '网页版：头像 → 设置 → 账户与安全 → API 口令',
        secureStorage: '仅在本机加密保存',
        showToken: '显示口令',
        hideToken: '隐藏口令',
        connectAndSync: '验证并开启同步',
        updateCredentialsSubmit: '更新凭证并继续同步',
        clientId: 'Client ID',
        clientSecret: 'Client Secret',
        redirectUri: 'OAuth 回调地址',
        oauthHint: '在开发者后台创建应用，将此地址填入 OAuth redirect URL。',
        startOAuth: '前往浏览器授权',
        oauthWaiting: '正在等待浏览器完成授权回调…',
        copyAuthUrl: '复制授权链接',
        copied: '已复制',
        manualCodeLabel: '如回调未自动跳回，可粘贴完整回调地址或授权码（code）',
        manualCodePlaceholder: 'http://127.0.0.1:43191/oauth/dida365/callback?code=... 或直接粘贴 code',
        completeManual: '完成授权',
        cancelOAuth: '取消授权',
        initialOptions: '同步内容',
        completedOptions: '已完成任务',
        syncInbox: '收集箱与无日期任务',
        syncSubtasks: '子任务',
        subtasksHint: '仅一级清单项',
        syncTags: '标签',
        syncQuadrant: '四象限与优先级双向映射',
        quadrantHint: '!1 高 · !2 中 · !3 低',
        syncCompleted: '同步历史已完成任务',
        historyDays: '已完成任务回溯范围',
        pushLocalCompleted: '首次绑定时推送本地已完成任务',
        daysOption: (n: number) => `最近 ${n} 天`,
        connectedStatus: '已连接',
        syncingStatus: '正在同步…',
        pausedStatus: '已暂停',
        reauthStatus: '需重新授权',
        errorStatus: '同步异常',
        syncNow: '立即同步',
        pause: '暂停同步',
        resume: '恢复同步',
        refreshProjects: '刷新清单',
        updateCredentials: '更新凭证 / 重授',
        cancelUpdate: '收起',
        disconnect: '断开关联',
        confirmDisconnectPrompt: '确认断开关联？不会删除本地笔记或云端任务，仅清除本机凭证与映射。',
        confirmDisconnect: '确认断开',
        cancel: '取消',
        disconnectHint: '断开关联仅清除本机凭证与映射，不会删除本地笔记或滴答清单云端任务。',
        reauthPreserveHint: '原地更新同区域凭证不会丢失已有任务映射，避免重复推送。',
        lastSync: (time: string) => `上次同步：${time}`,
        neverSynced: '尚未完成同步',
        summary: (s: NonNullable<DidaSyncStatus['lastSyncSummary']>) =>
          `本次拉取 ${s.pulled} 项 · 推送 ${s.pushed} 项 · 已完成 ${s.completedPulled} 项` +
          (s.omitted > 0 ? ` · ${s.omitted} 项保留仅本地` : ''),
        completedUnsupported: '当前账号/开放接口暂不支持批量拉取历史已完成列表，已关联任务的完成状态仍会自动同步。',
        projectScope: '清单同步范围',
        syncAllProjects: '同步全部未归档清单',
        selectProjects: '仅同步勾选的清单',
        noProjects: '暂未获取到清单，可点击“刷新清单”。',
        advancedSettings: '高级策略',
        deletePolicy: '当滴答清单中删除任务时',
        deleteUnlink: '保留本地任务，仅解除同步关联（推荐）',
        deleteRemove: '从本地移除（自动保留恢复备份）',
        intervalLabel: '自动同步间隔',
        secondsOption: (n: number) => `${Math.round(n / 60)} 分钟`,
        conflictsTitle: (n: number) => `发现 ${n} 项双端编辑冲突`,
        localSide: 'Kun 本地版本',
        remoteSide: '滴答清单版本',
        keepLocal: '保留本地',
        useRemote: '采用滴答清单',
        reauthNotice: '凭证已失效或过期，点击下方“更新凭证 / 重授”原地更新即可保留所有映射关系。'
      }
    : {
        title: 'Dida365 / TickTick Sync',
        close: 'Close',
        region: 'Region',
        dida365: 'Dida365 (China · dida365.com)',
        ticktick: 'TickTick (Global · ticktick.com)',
        authMode: 'Authentication',
        apiTokenTab: 'Personal API Token',
        oauthTab: 'Custom App OAuth 2.0',
        tokenLabel: 'API Token',
        tokenPlaceholder: 'Paste your API token (Bearer token)',
        tokenHint: 'On the web: Settings → Account & Security → API Token',
        secureStorage: 'Encrypted on this device',
        showToken: 'Show token',
        hideToken: 'Hide token',
        connectAndSync: 'Verify & Connect',
        updateCredentialsSubmit: 'Update Credentials & Sync',
        clientId: 'Client ID',
        clientSecret: 'Client Secret',
        redirectUri: 'OAuth Redirect URI',
        oauthHint: 'Use this exact redirect URI when registering your app in the developer portal.',
        startOAuth: 'Authorize in Browser',
        oauthWaiting: 'Waiting for browser authorization callback…',
        copyAuthUrl: 'Copy auth URL',
        copied: 'Copied',
        manualCodeLabel: 'If loopback did not return automatically, paste the callback URL or code',
        manualCodePlaceholder: 'http://127.0.0.1:43191/oauth/dida365/callback?code=... or code',
        completeManual: 'Complete Authorization',
        cancelOAuth: 'Cancel',
        initialOptions: 'Sync content',
        completedOptions: 'Completed tasks',
        syncInbox: 'Inbox & undated tasks',
        syncSubtasks: 'Subtasks',
        subtasksHint: 'First-level checklist items',
        syncTags: 'Tags',
        syncQuadrant: 'Quadrants ↔ priority',
        quadrantHint: '!1 High · !2 Medium · !3 Low',
        syncCompleted: 'Sync completed tasks',
        historyDays: 'Completed task lookback',
        pushLocalCompleted: 'Push existing local completed tasks on first sync',
        daysOption: (n: number) => `Last ${n} days`,
        connectedStatus: 'Connected',
        syncingStatus: 'Syncing…',
        pausedStatus: 'Paused',
        reauthStatus: 'Re-authorization required',
        errorStatus: 'Sync error',
        syncNow: 'Sync now',
        pause: 'Pause',
        resume: 'Resume',
        refreshProjects: 'Refresh lists',
        updateCredentials: 'Update credentials',
        cancelUpdate: 'Hide',
        disconnect: 'Disconnect',
        confirmDisconnectPrompt: 'Disconnect this account? Local notes and cloud tasks stay intact; only local tokens and sync mappings are cleared.',
        confirmDisconnect: 'Confirm disconnect',
        cancel: 'Cancel',
        disconnectHint: 'Disconnecting only removes local tokens and sync mappings. Local notes and cloud tasks stay intact.',
        reauthPreserveHint: 'Updating credentials in the same region preserves all task mappings to prevent duplicates.',
        lastSync: (time: string) => `Last synced: ${time}`,
        neverSynced: 'Not synced yet',
        summary: (s: NonNullable<DidaSyncStatus['lastSyncSummary']>) =>
          `Pulled ${s.pulled} · Pushed ${s.pushed} · Completed ${s.completedPulled}` +
          (s.omitted > 0 ? ` · ${s.omitted} local-only` : ''),
        completedUnsupported: 'Bulk completed-task history is unavailable on this endpoint; linked task completions still sync.',
        projectScope: 'List Scope',
        syncAllProjects: 'Sync all active lists',
        selectProjects: 'Only sync checked lists',
        noProjects: 'No lists cached yet. Click Refresh lists.',
        advancedSettings: 'Sync Policies',
        deletePolicy: 'When a task is deleted remotely',
        deleteUnlink: 'Keep local task and unlink (Recommended)',
        deleteRemove: 'Remove locally (saved to recovery table)',
        intervalLabel: 'Auto-sync interval',
        secondsOption: (n: number) => `${Math.round(n / 60)} min`,
        conflictsTitle: (n: number) => `${n} sync conflict${n === 1 ? '' : 's'} to resolve`,
        localSide: 'Kun Local',
        remoteSide: 'Dida365 / TickTick',
        keepLocal: 'Keep local',
        useRemote: 'Use remote',
        reauthNotice: 'Credentials expired or unauthorized. Use "Update credentials" below to refresh without losing task links.'
      }
}

export function DidaSyncDialog({ locale, controller, onClose }: Props) {
  const copy = didaCopy(locale)
  const { status, busy, error } = controller
  const dialogRef = useRef<HTMLDialogElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const formId = useId()
  const hydratedFromStatus = useRef(false)

  const [region, setRegion] = useState<DidaRegion>(status?.region ?? 'dida365')
  const [authTab, setAuthTab] = useState<DidaAuthMode>(status?.authMode ?? 'api-token')
  const [token, setToken] = useState('')
  const [showToken, setShowToken] = useState(false)
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [redirectUri, setRedirectUri] = useState(status?.config.oauthRedirectUri ?? DIDA_DEFAULT_REDIRECT_URI)
  const [manualCode, setManualCode] = useState('')
  const [copiedUrl, setCopiedUrl] = useState(false)
  const [reauthOpen, setReauthOpen] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)

  const [initialOptions, setInitialOptions] = useState({
    syncInbox: true,
    syncSubtasks: true,
    syncTags: true,
    syncQuadrantPriority: true,
    syncCompletedHistory: true,
    completedHistoryDays: 30,
    pushLocalCompletedOnInit: false
  })

  // Hydrate region / redirectUri / authTab once status resolves asynchronously.
  useEffect(() => {
    if (!status || hydratedFromStatus.current) return
    hydratedFromStatus.current = true
    setRegion(status.region)
    if (status.config.oauthRedirectUri) setRedirectUri(status.config.oauthRedirectUri)
    if (status.pendingOAuth) setAuthTab('oauth')
    else if (status.authMode) setAuthTab(status.authMode)
  }, [status])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal()
    else dialog.setAttribute('open', '')
    const handleCancel = (event: Event) => {
      event.preventDefault()
      onClose()
    }
    dialog.addEventListener('cancel', handleCancel)
    return () => dialog.removeEventListener('cancel', handleCancel)
  }, [onClose])

  const connected = Boolean(status?.connected)
  const pendingOAuth = status?.pendingOAuth ?? null
  const config = status?.config
  const combinedError = error ?? status?.error ?? null

  const isToken = authTab === 'api-token'
  const canSubmit = !busy && (isToken ? token.trim().length >= 8 : Boolean(clientId.trim() && clientSecret.trim()))
  const options = connected && config ? config : initialOptions

  // Footer actions can be triggered while the start of the form is off screen.
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }, [connected, pendingOAuth?.flowId, combinedError])

  function updateOptions(patch: Partial<typeof initialOptions>) {
    if (connected) void controller.updateConfig(patch)
    else setInitialOptions(current => ({ ...current, ...patch }))
  }

  async function handleCredentials(event: FormEvent) {
    event.preventDefault()
    if (!canSubmit) return
    // Reauthorization must not overwrite the account's current preferences.
    const request = connected ? { region } : { region, config: initialOptions }
    if (isToken) {
      const ok = await controller.connectApiToken({ ...request, token: token.trim() })
      if (ok) {
        setToken('')
        setShowToken(false)
        setReauthOpen(false)
      }
    } else {
      await controller.startOAuth({
        ...request,
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
        redirectUri: redirectUri.trim() || DIDA_DEFAULT_REDIRECT_URI
      })
    }
  }

  async function handleManualComplete(event: FormEvent) {
    event.preventDefault()
    if (!pendingOAuth || !manualCode.trim() || busy) return
    const ok = await controller.completeOAuthManual({
      flowId: pendingOAuth.flowId,
      codeOrUrl: manualCode.trim()
    })
    if (ok) {
      setManualCode('')
      setReauthOpen(false)
    }
  }

  function toggleProjectSelection(projectId: string) {
    if (!config) return
    const next = config.selectedProjectIds.includes(projectId)
      ? config.selectedProjectIds.filter(id => id !== projectId)
      : [...config.selectedProjectIds, projectId]
    void controller.updateConfig({ selectedProjectIds: next })
  }

  const phaseLabel =
    status?.phase === 'syncing'
      ? copy.syncingStatus
      : status?.phase === 'paused'
        ? copy.pausedStatus
        : status?.phase === 'reauth_required'
          ? copy.reauthStatus
          : status?.phase === 'error'
            ? copy.errorStatus
            : copy.connectedStatus

  const renderPendingOAuthBlock = () =>
    pendingOAuth && (
      <div className="dida-oauth-pending">
        <p className="dida-status-line">
          <RefreshCw size={14} className="ct-spin" aria-hidden="true" />
          <span>{copy.oauthWaiting}</span>
        </p>
        <div className="dida-oauth-actions">
          <button
            type="button"
            className="dnt-button"
            onClick={() => {
              void navigator.clipboard?.writeText(pendingOAuth.authUrl).then(() => {
                setCopiedUrl(true)
                setTimeout(() => setCopiedUrl(false), 2000)
              })
            }}
          >
            <Copy size={14} aria-hidden="true" />
            <span>{copiedUrl ? copy.copied : copy.copyAuthUrl}</span>
          </button>
          <button
            type="button"
            className="dnt-button"
            disabled={busy}
            onClick={() => void controller.cancelOAuth()}
          >
            <span>{copy.cancelOAuth}</span>
          </button>
        </div>
        <form className="dida-form" onSubmit={handleManualComplete}>
          <label className="dnt-form-field">
            <span>{copy.manualCodeLabel}</span>
            <input
              type="text"
              value={manualCode}
              placeholder={copy.manualCodePlaceholder}
              disabled={busy}
              onChange={event => setManualCode(event.currentTarget.value)}
            />
          </label>
          <div className="dida-submit-row">
            <button type="submit" className="dnt-button dnt-primary" disabled={busy || !manualCode.trim()}>
              <Check size={14} aria-hidden="true" />
              <span>{copy.completeManual}</span>
            </button>
          </div>
        </form>
      </div>
    )

  const renderOptions = () => (
    <>
      <fieldset className="dnt-choices dida-options" disabled={busy}>
        <legend>{copy.initialOptions}</legend>
        {!connected && (
          <label>
            <input type="checkbox" checked={options.syncInbox} onChange={e => updateOptions({ syncInbox: e.currentTarget.checked })} />
            <span>{copy.syncInbox}</span><small>inbox.md</small>
          </label>
        )}
        <label>
          <input type="checkbox" checked={options.syncSubtasks} onChange={e => updateOptions({ syncSubtasks: e.currentTarget.checked })} />
          <span>{copy.syncSubtasks}</span><small>{copy.subtasksHint}</small>
        </label>
        <label>
          <input type="checkbox" checked={options.syncTags} onChange={e => updateOptions({ syncTags: e.currentTarget.checked })} />
          <span>{copy.syncTags}</span>
        </label>
        <label>
          <input type="checkbox" checked={options.syncQuadrantPriority} onChange={e => updateOptions({ syncQuadrantPriority: e.currentTarget.checked })} />
          <span>{copy.syncQuadrant}</span><small>{copy.quadrantHint}</small>
        </label>
      </fieldset>
      <fieldset className="dnt-choices dida-options" disabled={busy}>
        <legend>{copy.completedOptions}</legend>
        <div className="dida-history">
          <label>
            <input type="checkbox" checked={options.syncCompletedHistory} onChange={e => updateOptions({ syncCompletedHistory: e.currentTarget.checked })} />
            <span>{copy.syncCompleted}</span>
          </label>
          {options.syncCompletedHistory && (
            <select
              aria-label={copy.historyDays}
              value={options.completedHistoryDays}
              onChange={e => updateOptions({ completedHistoryDays: Number(e.currentTarget.value) })}
            >
              {[7, 30, 90, 365].map(days => <option key={days} value={days}>{copy.daysOption(days)}</option>)}
            </select>
          )}
        </div>
        {!connected && (
          <label>
            <input type="checkbox" checked={options.pushLocalCompletedOnInit} onChange={e => updateOptions({ pushLocalCompletedOnInit: e.currentTarget.checked })} />
            <span>{copy.pushLocalCompleted}</span>
          </label>
        )}
      </fieldset>
    </>
  )

  const submitCredentials = (
    <button type="submit" form={formId} className="dnt-button dnt-primary" disabled={!canSubmit}>
      {busy ? <RefreshCw size={14} className="ct-spin" aria-hidden="true" />
        : isToken ? <Check size={15} aria-hidden="true" /> : <ExternalLink size={14} aria-hidden="true" />}
      <span>{isToken ? (connected ? copy.updateCredentialsSubmit : copy.connectAndSync) : copy.startOAuth}</span>
    </button>
  )

  const renderCredentialsForm = (isReauth: boolean) => (
    <div className={isReauth ? 'dida-reauth-panel' : 'dida-connect-pane'}>
      <div className="dnt-form-field dida-region">
        <label htmlFor="dida-region-select">{copy.region}</label>
        <select
          id="dida-region-select"
          value={region}
          disabled={busy || Boolean(pendingOAuth)}
          onChange={event => setRegion(event.currentTarget.value as DidaRegion)}
        >
          <option value="dida365">{copy.dida365}</option>
          <option value="ticktick">{copy.ticktick}</option>
        </select>
      </div>

      {isReauth && <p className="dida-hint">{copy.reauthPreserveHint}</p>}

      {pendingOAuth ? (
        renderPendingOAuthBlock()
      ) : (
        <>
          <div className="dida-tabs" role="tablist" aria-label={copy.authMode}>
            {(['api-token', 'oauth'] as const).map(mode => (
              <button
                key={mode}
                type="button"
                role="tab"
                id={`${formId}-${mode}`}
                aria-controls={`${formId}-panel`}
                aria-selected={authTab === mode}
                tabIndex={authTab === mode ? 0 : -1}
                disabled={busy}
                onClick={() => { setAuthTab(mode); setShowToken(false) }}
                onKeyDown={event => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                  event.preventDefault()
                  const next = event.key === 'Home' ? 'api-token' : event.key === 'End' ? 'oauth' : isToken ? 'oauth' : 'api-token'
                  const tab = document.getElementById(`${formId}-${next}`)
                  tab?.focus()
                  tab?.click()
                }}
              >
                {mode === 'api-token' ? <KeyRound size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}
                <span>{mode === 'api-token' ? copy.apiTokenTab : copy.oauthTab}</span>
              </button>
            ))}
          </div>

          <form id={formId} className="dida-form" onSubmit={handleCredentials}>
            <div id={`${formId}-panel`} role="tabpanel" aria-labelledby={`${formId}-${authTab}`}>
              {isToken ? (
                <div className="dnt-form-field">
                  <div className="dida-token-label">
                    <label htmlFor={`${formId}-token`}>{copy.tokenLabel}</label>
                    <span className="dida-hint"><LockKeyhole size={12} aria-hidden="true" />{copy.secureStorage}</span>
                  </div>
                  <div className="dida-secret-row">
                    <input
                      id={`${formId}-token`}
                      aria-describedby={`${formId}-hint`}
                      type={showToken ? 'text' : 'password'}
                      value={token}
                      placeholder={copy.tokenPlaceholder}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={busy}
                      onChange={event => setToken(event.currentTarget.value)}
                    />
                    <button
                      type="button"
                      className="dnt-icon"
                      aria-label={showToken ? copy.hideToken : copy.showToken}
                      onClick={() => setShowToken(v => !v)}
                    >
                      {showToken ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                  <p id={`${formId}-hint`} className="dida-hint">{copy.tokenHint}</p>
                </div>
              ) : (
                <div className="dida-oauth-fields">
                  <label className="dnt-form-field">
                    <span>{copy.clientId}</span>
                    <input type="text" value={clientId} autoComplete="off" disabled={busy}
                      onChange={event => setClientId(event.currentTarget.value)} />
                  </label>
                  <label className="dnt-form-field">
                    <span>{copy.clientSecret}</span>
                    <input type="password" value={clientSecret} autoComplete="off" disabled={busy}
                      onChange={event => setClientSecret(event.currentTarget.value)} />
                  </label>
                  <label className="dnt-form-field">
                    <span>{copy.redirectUri}</span>
                    <input type="text" value={redirectUri} disabled={busy}
                      onChange={event => setRedirectUri(event.currentTarget.value)} />
                  </label>
                  <p className="dida-hint">{copy.oauthHint}</p>
                </div>
              )}
            </div>
            {isReauth ? (
              <div className="dida-submit-row">
                <button type="button" className="dnt-button" disabled={busy} onClick={() => setReauthOpen(false)}>
                  {copy.cancel}
                </button>
                {submitCredentials}
              </div>
            ) : renderOptions()}
          </form>
        </>
      )}
    </div>
  )

  return (
    <dialog
      ref={dialogRef}
      className="dida-dialog"
      aria-modal="true"
      aria-label={copy.title}
      onKeyDown={event => {
        // Prevent dialog shortcuts (e.g. Cmd/Ctrl+N or Escape) from leaking to the underlying task workspace.
        event.stopPropagation()
      }}
      onClick={event => {
        if (event.target === dialogRef.current) onClose()
      }}
    >
      <header>
        <h2 className="dida-dialog-title">
          <ListChecks size={17} aria-hidden="true" />
          <span>{copy.title}</span>
        </h2>
        <button type="button" className="dnt-icon" aria-label={copy.close} onClick={onClose}>
          <X size={16} />
        </button>
      </header>

      <div ref={bodyRef} className="dida-dialog-body">
        {combinedError && (
          <div className="dnt-error dida-alert" role="alert">
            <AlertTriangle size={15} aria-hidden="true" />
            <span>{combinedError}</span>
          </div>
        )}

        {!connected ? (
          renderCredentialsForm(false)
        ) : (
          <div className="dida-connected-pane">
            <section className="dida-status-card" data-phase={status?.phase}>
              <div className="dida-status-top">
                <strong>{status?.accountLabel}</strong>
                <span className="dida-badge" data-phase={status?.phase}>{phaseLabel}</span>
              </div>
              <p className="dida-meta">
                {status?.lastSyncAt
                  ? copy.lastSync(new Date(status.lastSyncAt).toLocaleString(locale))
                  : copy.neverSynced}
              </p>
              {status?.lastSyncSummary && (
                <p className="dida-meta">{copy.summary(status.lastSyncSummary)}</p>
              )}
              {status?.phase === 'reauth_required' && (
                <p className="dida-warn">{copy.reauthNotice}</p>
              )}
              {status?.completedHistorySupported === false && config?.syncCompletedHistory && (
                <p className="dida-hint">{copy.completedUnsupported}</p>
              )}
              <div className="dida-action-bar">
                <button
                  type="button"
                  className="dnt-button dnt-primary"
                  disabled={busy || status?.phase === 'syncing'}
                  onClick={() => void controller.syncNow()}
                >
                  <RefreshCw size={14} className={status?.phase === 'syncing' ? 'ct-spin' : undefined} aria-hidden="true" />
                  <span>{copy.syncNow}</span>
                </button>
                <button
                  type="button"
                  className="dnt-button"
                  disabled={busy || !config}
                  onClick={() => void controller.updateConfig({ enabled: !config?.enabled })}
                >
                  {config?.enabled ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                  <span>{config?.enabled ? copy.pause : copy.resume}</span>
                </button>
                <button
                  type="button"
                  className="dnt-button"
                  disabled={busy}
                  onClick={() => void controller.refreshProjects()}
                >
                  <span>{copy.refreshProjects}</span>
                </button>
                <button
                  type="button"
                  className={`dnt-button${status?.phase === 'reauth_required' ? ' dnt-primary' : ''}`}
                  disabled={busy}
                  onClick={() => {
                    setConfirmDisconnect(false)
                    setReauthOpen(open => !open)
                  }}
                >
                  <KeyRound size={14} aria-hidden="true" />
                  <span>{reauthOpen ? copy.cancelUpdate : copy.updateCredentials}</span>
                </button>
                <button
                  type="button"
                  className="dnt-button dnt-danger"
                  disabled={busy}
                  onClick={() => {
                    setReauthOpen(false)
                    setConfirmDisconnect(open => !open)
                  }}
                >
                  <Unlink size={14} aria-hidden="true" />
                  <span>{copy.disconnect}</span>
                </button>
              </div>
              {confirmDisconnect ? (
                <div className="dida-confirm-bar" role="alert">
                  <span>{copy.confirmDisconnectPrompt}</span>
                  <div className="dida-confirm-actions">
                    <button type="button" className="dnt-button" disabled={busy} onClick={() => setConfirmDisconnect(false)}>
                      {copy.cancel}
                    </button>
                    <button
                      type="button"
                      className="dnt-button dnt-danger"
                      disabled={busy}
                      onClick={() => {
                        setConfirmDisconnect(false)
                        void controller.disconnect()
                      }}
                    >
                      {copy.confirmDisconnect}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="dida-hint">{copy.disconnectHint}</p>
              )}
              {(reauthOpen || pendingOAuth) && renderCredentialsForm(true)}
            </section>

            {status && status.conflicts.length > 0 && (
              <section className="dida-section dida-conflicts">
                <h3>{copy.conflictsTitle(status.conflicts.length)}</h3>
                {status.conflicts.map(conflict => (
                  <div key={conflict.conflictId} className="dida-conflict-card">
                    <div className="dida-conflict-head">
                      <strong>{conflict.title}</strong>
                      <small>{conflict.fields.join(', ')}</small>
                    </div>
                    <div className="dida-conflict-grid">
                      <div>
                        <h4>{copy.localSide}</h4>
                        <pre>{conflict.localSummary}</pre>
                      </div>
                      <div>
                        <h4>{copy.remoteSide}</h4>
                        <pre>{conflict.remoteSummary}</pre>
                      </div>
                    </div>
                    <div className="dida-conflict-actions">
                      <button
                        type="button"
                        className="dnt-button"
                        disabled={busy}
                        onClick={() => void controller.resolveConflict({ conflictId: conflict.conflictId, keepLocal: true })}
                      >
                        {copy.keepLocal}
                      </button>
                      <button
                        type="button"
                        className="dnt-button dnt-primary"
                        disabled={busy}
                        onClick={() => void controller.resolveConflict({ conflictId: conflict.conflictId, keepLocal: false })}
                      >
                        {copy.useRemote}
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            )}

            {config && (
              <>
                <section className="dida-section">
                  <h3>{copy.projectScope}</h3>
                  <fieldset className="dnt-choices">
                    <label>
                      <input
                        type="checkbox"
                        checked={config.syncInbox}
                        disabled={busy}
                        onChange={e => void controller.updateConfig({ syncInbox: e.currentTarget.checked })}
                      />
                      <span>{copy.syncInbox}</span><small>inbox.md</small>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="dida-project-mode"
                        checked={config.syncAllProjects}
                        disabled={busy}
                        onChange={() => void controller.updateConfig({ syncAllProjects: true })}
                      />
                      <span>{copy.syncAllProjects}</span>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="dida-project-mode"
                        checked={!config.syncAllProjects}
                        disabled={busy}
                        onChange={() => void controller.updateConfig({ syncAllProjects: false })}
                      />
                      <span>{copy.selectProjects}</span>
                    </label>
                  </fieldset>
                  {!config.syncAllProjects && (
                    <div className="dida-project-list">
                      {(status?.projects ?? []).filter(p => !p.closed).length === 0 ? (
                        <p className="dida-hint">{copy.noProjects}</p>
                      ) : (
                        (status?.projects ?? [])
                          .filter(p => !p.closed)
                          .map(project => (
                            <label key={project.id} className="dida-project-item">
                              <input
                                type="checkbox"
                                checked={config.selectedProjectIds.includes(project.id)}
                                disabled={busy}
                                onChange={() => toggleProjectSelection(project.id)}
                              />
                              <span>{project.name}</span>
                            </label>
                          ))
                      )}
                    </div>
                  )}
                </section>

                {renderOptions()}

                <section className="dida-section">
                  <h3>{copy.advancedSettings}</h3>
                  <div className="dnt-form-field">
                    <label htmlFor="dida-delete-policy">{copy.deletePolicy}</label>
                    <select
                      id="dida-delete-policy"
                      value={config.remoteDeletePolicy}
                      disabled={busy}
                      onChange={e =>
                        void controller.updateConfig({
                          remoteDeletePolicy: e.currentTarget.value as DidaRemoteDeletePolicy
                        })
                      }
                    >
                      <option value="unlink">{copy.deleteUnlink}</option>
                      <option value="remove-local">{copy.deleteRemove}</option>
                    </select>
                  </div>
                  <div className="dnt-form-field">
                    <label htmlFor="dida-interval">{copy.intervalLabel}</label>
                    <select
                      id="dida-interval"
                      value={config.autoSyncIntervalSeconds}
                      disabled={busy}
                      onChange={e =>
                        void controller.updateConfig({
                          autoSyncIntervalSeconds: Number(e.currentTarget.value)
                        })
                      }
                    >
                      {[60, 120, 300, 600].map(sec => (
                        <option key={sec} value={sec}>{copy.secondsOption(sec)}</option>
                      ))}
                    </select>
                  </div>
                </section>
              </>
            )}
          </div>
        )}
      </div>

      <footer>
        <button type="button" className="dnt-button" onClick={onClose}>
          {connected || pendingOAuth ? copy.close : copy.cancel}
        </button>
        {!connected && !pendingOAuth && submitCredentials}
      </footer>
    </dialog>
  )
}
