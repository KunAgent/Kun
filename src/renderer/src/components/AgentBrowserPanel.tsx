import {
  useEffect,
  useRef,
  useState,
  type ReactElement
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Hand,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2
} from 'lucide-react'
import { useAgentBrowserPanelLifecycle } from './agent-browser-panel-lifecycle'
import { AgentBrowserClearConfirmation } from './AgentBrowserClearConfirmation'
import { WebReader } from './WebReader'
import { BROWSER_PREVIEW_FIT_WIDTH, BROWSER_PREVIEW_RADIUS } from './agent-browser-preview-layout'
import { browserPreviewStatusKey } from './agent-browser-preview-status'

type AgentBrowserPanelProps = {
  threadId: string | null
  expectedTurnId?: string
  active: boolean
  onTitleChange?: (title: string) => void
  variant?: 'full' | 'pip'
  layoutVersion?: string | number
  displayVisible?: boolean
}

export function AgentBrowserPanel(props: AgentBrowserPanelProps): ReactElement {
  return <ScopedAgentBrowserPanel
    key={JSON.stringify([props.threadId, props.expectedTurnId, props.active])}
    {...props}
    threadId={props.active ? props.threadId : null}
  />
}

function ScopedAgentBrowserPanel({
  threadId,
  expectedTurnId,
  onTitleChange,
  variant = 'full',
  layoutVersion,
  displayVisible = true
}: AgentBrowserPanelProps): ReactElement {
  const { t } = useTranslation('common')
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [reading, setReading] = useState(false)
  const compact = variant === 'pip'
  const { state, operationError, pendingOperation, run } = useAgentBrowserPanelLifecycle(
    threadId, expectedTurnId, hostRef, {
      layoutVersion,
      cornerRadius: compact ? BROWSER_PREVIEW_RADIUS : 0,
      fitWidth: compact ? BROWSER_PREVIEW_FIT_WIDTH : undefined,
      displayVisible: displayVisible && !confirmClear && !reading
    }
  )
  const activeTab = state.tabs.find((tab) => tab.id === state.activeTabId) ?? state.tabs[0]
  const busy = Boolean(pendingOperation)
  const consent = Boolean(state.pendingOriginConsent || state.pendingActionConsent)
  const pageActionsDisabled = busy || consent || state.lifecycle === 'stopped'
  const zoom = activeTab?.zoomPercent ?? 100
  const zoomOptions = [...new Set([50, 67, 80, 90, 100, 110, 125, 150, 175, 200, zoom])].sort((a, b) => a - b)
  const turnScope = expectedTurnId ? { expectedTurnId } : {}

  useEffect(() => {
    const title = activeTab?.title?.trim() || t('browserUseAgentMode')
    onTitleChange?.(title)
  }, [activeTab?.title, onTitleChange, t])

  useEffect(() => { setConfirmClear(false) }, [state.sessionId, state.turnId, consent])

  const stop = (): void => {
    setConfirmClear(false)
    if (!threadId) return
    void run(() => expectedTurnId
      ? window.kunGui.stopBrowserUse(threadId, expectedTurnId)
      : window.kunGui.stopBrowserUse(threadId), true)
  }

  const clear = (): void => {
    setConfirmClear(false)
    if (!threadId) return
    void run(() => expectedTurnId
      ? window.kunGui.clearBrowserUse(threadId, expectedTurnId)
      : window.kunGui.clearBrowserUse(threadId))
  }

  const decideOrigin = (decision: 'allow-once' | 'deny'): void => {
    const request = state.pendingOriginConsent
    if (!threadId || !request) return
    void run(() => window.kunGui.decideBrowserUseOrigin({
      threadId,
      ...turnScope,
      requestId: request.id,
      decision
    }))
  }

  const decideAction = (decision: 'allow-once' | 'deny'): void => {
    const request = state.pendingActionConsent
    if (!threadId || !request) return
    void run(() => window.kunGui.decideBrowserUseAction({
      threadId,
      ...turnScope,
      requestId: request.id,
      decision
    }))
  }

  const navigate = (command: 'back' | 'forward' | 'reload'): void => {
    if (!threadId) return
    void run(() => window.kunGui.navigateBrowserUse({ threadId, ...turnScope, command }))
  }

  const toggleControl = (): void => {
    if (!threadId) return
    void run(() => window.kunGui.setBrowserUseControl({
      threadId,
      ...turnScope,
      controlOwner: state.controlOwner === 'agent' ? 'manual' : 'agent'
    }))
  }

  const statusTone = operationError || state.lifecycle === 'error' || state.capabilityStatus === 'unavailable'
    ? 'text-red-600 dark:text-red-300'
    : state.controlOwner === 'manual'
      ? 'text-ds-ink'
      : 'text-ds-muted'

  return (
    <aside
      data-browser-use-variant={variant}
      className="ds-sidebar-surface flex h-full min-h-0 flex-col"
    >
      {!compact ? (
        <>
          <div className="ds-sidebar-surface-chrome flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-ds-border-muted px-3 py-2">
            <div className="flex shrink-0 items-center gap-1 rounded-full bg-ds-surface-subtle p-0.5 dark:bg-white/[0.08]">
              <button
                type="button"
                onClick={() => navigate('back')}
                disabled={pageActionsDisabled || !activeTab?.canGoBack}
                aria-label={t('browserBack')}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-ds-faint hover:bg-ds-hover disabled:opacity-30"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => navigate('forward')}
                disabled={pageActionsDisabled || !activeTab?.canGoForward}
                aria-label={t('browserForward')}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-ds-faint hover:bg-ds-hover disabled:opacity-30"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => navigate('reload')}
                disabled={pageActionsDisabled || !activeTab}
                aria-label={t('browserReload')}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-ds-faint hover:bg-ds-hover disabled:opacity-30"
              >
                {activeTab?.loading
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  : <RefreshCw className="h-3.5 w-3.5" />}
              </button>
            </div>

            <div className="min-w-0 flex-1 basis-28">
              <div className="truncate text-[12px] font-semibold text-ds-ink">
                {activeTab?.title || t('browserUseWaitingForAgent')}
              </div>
              <div className="truncate text-[10.5px] text-ds-faint">
                {activeTab?.origin || t('browserUseTemporaryAnonymous')}
              </div>
            </div>

            {activeTab && threadId && state.sessionId && state.mode === 'public' && <WebReader
              key={`${state.sessionId}:${state.turnId}:${activeTab.id}:${activeTab.sanitizedUrl}`}
              onOpenChange={setReading}
              disabled={pageActionsDisabled || activeTab.loading || state.controlOwner !== 'manual'}
              hint={state.controlOwner === 'manual' ? undefined : t('readerManual')}
              target={() => state.sessionId ? {
                kind: 'browser', url: activeTab.sanitizedUrl, threadId, tabId: activeTab.id,
                sessionId: state.sessionId, turnId: state.turnId
              } : undefined} />}
            <select aria-label={t('browserUsePageZoom')} title={t('browserUsePageZoomHint')}
              value={zoom} disabled={pageActionsDisabled || !activeTab}
              onChange={(event) => {
                const zoomPercent = Number(event.target.value)
                if (threadId) void run(() => window.kunGui.setBrowserUseZoom({ threadId, ...turnScope, zoomPercent }))
              }}
              className="h-8 rounded-md border border-ds-border-muted bg-ds-card px-1 text-[11px] text-ds-ink disabled:opacity-35">
              {zoomOptions.map((value) => <option key={value} value={value}>{value}%</option>)}
            </select>
            <div className={`flex min-w-0 max-w-full items-center gap-1 text-[10.5px] font-semibold ${statusTone}`}>
              {state.controlOwner === 'manual'
                ? <Hand className="h-3.5 w-3.5" />
                : <ShieldCheck className="h-3.5 w-3.5" />}
              <span className="min-w-0 break-words">{t(browserPreviewStatusKey(state, operationError))}</span>
            </div>
          </div>

          <div className="ds-sidebar-surface-chrome flex shrink-0 flex-wrap items-center gap-1.5 border-b border-ds-border-muted px-3 py-2">
            <span className="rounded-full border border-ds-border-muted bg-ds-card px-2 py-1 text-[10px] font-semibold text-ds-muted">
              {state.mode === 'public' ? t('browserUsePublicMode') : t('browserUseLocalMode')}
            </span>
            {state.budget ? (
              <span className="text-[10px] text-ds-faint">
                {t('browserUseBudget', {
                  observations: state.budget.observationRemaining,
                  interactions: state.budget.interactionRemaining
                })}
              </span>
            ) : null}
            <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
              <button
                type="button"
                onClick={toggleControl}
                disabled={pageActionsDisabled || !state.sessionId}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card px-2 text-[10.5px] font-semibold text-ds-muted hover:text-ds-ink disabled:opacity-35"
              >
                {state.controlOwner === 'agent'
                  ? <Hand className="h-3 w-3" />
                  : <Bot className="h-3 w-3" />}
                {state.controlOwner === 'agent'
                  ? t('browserUseTakeControl')
                  : t('browserUseReturnControl')}
              </button>
              <button
                type="button"
                onClick={stop}
                disabled={pendingOperation === 'stop' || !state.sessionId || state.lifecycle === 'stopped'}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[10.5px] font-semibold text-red-600 hover:bg-red-500/10 disabled:opacity-35"
              >
                <Square className="h-3 w-3" />
                {t('browserUseStop')}
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                disabled={busy || !state.sessionId || Boolean(state.pendingOriginConsent || state.pendingActionConsent)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ds-faint hover:bg-red-500/10 hover:text-red-600 disabled:opacity-35"
                aria-label={t('browserUseClear')}
                title={t('browserUseClear')}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </>
      ) : null}

      {operationError || state.reason || (activeTab?.loading === false && state.lifecycle === 'error') ? (
        <div className={`shrink-0 border-b border-red-500/20 bg-red-500/10 text-red-700 dark:text-red-200 ${
          compact ? 'px-2.5 py-1.5 text-[10px]' : 'px-3 py-2 text-[11px]'
        }`}>
          {operationError || state.reason || t('browserUseUnavailable')}
        </div>
      ) : null}

      <div ref={hostRef} className="ds-sidebar-surface-body relative min-h-0 flex-1 overflow-hidden">
        {!state.sessionId ? (
          <BrowserEmptyState
            compact={compact}
            icon={state.capabilityStatus === 'disabled' ? 'alert' : 'ready'}
            title={state.capabilityStatus === 'disabled'
              ? t('browserUseDisabledTitle')
              : t('browserUseWaitingForAgent')}
            body={state.capabilityStatus === 'disabled'
              ? t('browserUseDisabledBody')
              : t('browserUseWaitingBody')}
          />
        ) : !activeTab && state.lifecycle === 'loading' ? (
          <BrowserEmptyState
            compact={compact}
            icon="loading"
            title={t('browserUseStartingTitle')}
            body={t('browserUseStartingBody')}
          />
        ) : state.lifecycle === 'stopped' ? (
          <BrowserEmptyState compact={compact} icon="ready" title={t('browserUseStopped')} body={t('browserUseStoppedBody')} />
        ) : state.lifecycle === 'error' || operationError ? (
          <BrowserEmptyState
            compact={compact}
            icon="alert"
            title={t('browserUseInitializationFailed')}
            body={operationError || state.reason || t('browserUseUnavailable')}
            action={threadId ? <div className="mt-3 flex flex-wrap justify-center gap-2">
              {activeTab ? <button type="button" onClick={() => navigate('reload')} disabled={busy}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-ds-border px-3 text-xs text-ds-ink disabled:opacity-35">
                <RefreshCw size={14} />{t('browserReload')}
              </button> : null}
              <button
                type="button"
                onClick={stop}
                disabled={busy}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-red-500/30 px-3 text-[11px] font-semibold text-red-600 hover:bg-red-500/10 dark:text-red-300"
              >
                <Square className="h-3 w-3" />
                {t('browserUseStop')}
              </button>
            </div> : undefined}
          />
        ) : !activeTab ? (
          <BrowserEmptyState
            compact={compact}
            icon="ready"
            title={t('browserUseWaitingForAgent')}
            body={t('browserUseWaitingBody')}
          />
        ) : null}

        {state.pendingOriginConsent ? (
          <div className="ds-sidebar-surface-body absolute inset-0 z-10 flex flex-col items-center justify-center overflow-hidden p-3">
            <div className="w-full max-w-md overflow-y-auto rounded-xl border border-ds-border-strong bg-ds-card p-4 shadow-xl">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-ds-ink">
                <ShieldAlert className="h-4 w-4 text-amber-500" />
                {state.pendingOriginConsent.mode === 'local-development' && `${t('browserUseDevPreviewTab')} · `}
                {t('browserUseOriginConsentTitle')}
              </div>
              <p className="mt-2 text-[11px] leading-5 text-ds-muted">
                {state.pendingOriginConsent.mode === 'local-development'
                  ? t('browserUseSettingsLocalDesc')
                  : t('browserUseOriginConsentBody')}
              </p>
              <div className="mt-3 break-all rounded-lg bg-ds-surface-subtle px-3 py-2 font-mono text-[11px] text-ds-ink">
                {state.pendingOriginConsent.origin}
              </div>
              <div className="sticky -bottom-4 -mx-4 mt-4 flex flex-wrap justify-end gap-2 border-t border-ds-border-muted bg-ds-card px-4 py-3">
                <ConsentButton disabled={busy} onClick={() => decideOrigin('deny')}>
                  {t('browserUseDeny')}
                </ConsentButton>
                <ConsentButton primary disabled={busy} onClick={() => decideOrigin('allow-once')}>
                  {t('browserUseAllowOriginOnce')}
                </ConsentButton>
              </div>
            </div>
          </div>
        ) : null}

        {state.pendingActionConsent ? (
          <div className="ds-sidebar-surface-body absolute inset-0 z-10 flex flex-col items-center justify-center overflow-hidden p-3">
            <div className="w-full max-w-lg overflow-y-auto rounded-xl border border-ds-border-strong bg-ds-card p-4 shadow-xl">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-ds-ink">
                <ShieldAlert className="h-4 w-4 text-amber-500" />
                {t('browserUseActionConsentTitle')}
              </div>
              {state.pendingActionConsent.previewDataUrl ? (
                <img
                  src={state.pendingActionConsent.previewDataUrl}
                  alt={t('browserUseTargetPreview')}
                  className={`mt-3 w-full rounded-lg border border-ds-border-muted object-contain ${compact ? 'max-h-28' : 'max-h-56'}`}
                />
              ) : null}
              <dl className="mt-3 grid grid-cols-[6rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-[11px]">
                <dt className="text-ds-faint">{t('browserUseAction')}</dt>
                <dd className="font-semibold text-ds-ink">{state.pendingActionConsent.action}</dd>
                <dt className="text-ds-faint">{t('browserUseTarget')}</dt>
                <dd className="break-words text-ds-ink">
                  {state.pendingActionConsent.targetRole}: {state.pendingActionConsent.targetName}
                </dd>
                <dt className="text-ds-faint">{t('browserUseOrigin')}</dt>
                <dd className="break-all text-ds-ink">{state.pendingActionConsent.origin}</dd>
                {state.pendingActionConsent.textPreview !== undefined ? (
                  <>
                    <dt className="text-ds-faint">{t('browserUseText')}</dt>
                    <dd className="break-words rounded bg-ds-surface-subtle px-2 py-1 text-ds-ink">
                      {state.pendingActionConsent.textPreview}
                    </dd>
                  </>
                ) : null}
              </dl>
              <p className="mt-3 text-[10.5px] leading-5 text-ds-muted">
                {t('browserUseActionConsentBody')}
              </p>
              <div className="sticky -bottom-4 -mx-4 mt-4 flex flex-wrap justify-end gap-2 border-t border-ds-border-muted bg-ds-card px-4 py-3">
                <ConsentButton disabled={busy} onClick={() => decideAction('deny')}>
                  {t('browserUseDeny')}
                </ConsentButton>
                <ConsentButton primary disabled={busy} onClick={() => decideAction('allow-once')}>
                  {t('browserUseAllowOnce')}
                </ConsentButton>
              </div>
            </div>
          </div>
        ) : null}
        {confirmClear && !state.pendingOriginConsent && !state.pendingActionConsent ? (
          <AgentBrowserClearConfirmation onCancel={() => setConfirmClear(false)} onConfirm={clear} />
        ) : null}
      </div>
    </aside>
  )
}

function BrowserEmptyState({
  compact = false,
  icon,
  title,
  body,
  action
}: {
  compact?: boolean
  icon: 'alert' | 'loading' | 'ready'
  title: string
  body: string
  action?: ReactElement
}): ReactElement {
  return (
    <div className={`absolute inset-0 flex flex-col items-center justify-center overflow-auto text-center ${compact ? 'px-4 py-3' : 'px-8'}`}>
      {icon === 'loading'
        ? <Loader2 className={`${compact ? 'h-7 w-7' : 'h-10 w-10'} animate-spin text-accent motion-reduce:animate-none`} />
        : icon === 'alert'
          ? <ShieldAlert className={`${compact ? 'h-7 w-7' : 'h-12 w-12'} text-red-500`} />
          : <ShieldCheck className={`${compact ? 'h-7 w-7' : 'h-12 w-12'} text-ds-faint`} />}
      <div className={`${compact ? 'mt-2 text-[12px]' : 'mt-4 text-[13px]'} font-semibold text-ds-ink`}>{title}</div>
      <div className={`${compact ? 'mt-1 text-[10.5px] leading-4' : 'mt-2 text-[11px] leading-5'} max-w-sm text-ds-muted`}>{body}</div>
      {action}
    </div>
  )
}

function ConsentButton({
  children,
  primary = false,
  disabled = false,
  onClick
}: {
  children: string
  primary?: boolean
  disabled?: boolean
  onClick: () => void
}): ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex min-h-8 max-w-full items-center justify-center whitespace-normal break-words rounded-lg px-3 py-1.5 text-center text-[11px] font-semibold transition ${
        primary
          ? 'bg-accent text-white hover:brightness-105'
          : 'border border-ds-border-muted bg-ds-surface-subtle text-ds-muted hover:text-ds-ink'
      }`}
    >
      {children}
    </button>
  )
}
