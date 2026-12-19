import {
  AlertCircle,
  CheckCircle2,
  FolderCode,
  FolderOpen,
  Loader2,
  MessageSquarePlus,
  Plus,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2
} from 'lucide-react'
import { localProviderStatus } from './settings-section-providers-local-extensions-status'
import { useCallback, useEffect, useState, type ReactElement } from 'react'
import type { LocalProviderExtensionCandidate } from '@shared/extension-ipc'
import { ExtensionAccountManagement } from '../extensions/ExtensionAccountManagement'
import { boundedPlainText } from '../extensions/safe-text'
import { settingsButtonClass } from './settings-button'
import { InlineNoticeView, Toggle } from './settings-controls'
import { StatusPill } from './settings-section-providers-controls'
import type {
  InstalledLocalProviderExtension,
  LocalProviderExtensionsState,
  LocalProviderSelection
} from './settings-section-providers-local-extensions'

function TechnicalDetails({ state, detail }: { state: LocalProviderExtensionsState; detail?: string }) {
  return detail ? (
    <details className="min-w-0 break-words text-[12px]">
      <summary className="cursor-pointer">{state.copy('技术详情', 'Technical details')}</summary>
      <pre className="whitespace-pre-wrap break-all">{boundedPlainText(detail, 2000)}</pre>
    </details>
  ) : null
}

function CandidateDetailPanel({
  state,
  candidate
}: {
  state: LocalProviderExtensionsState
  candidate: LocalProviderExtensionCandidate
}): ReactElement {
  const installing = state.busyKey === `install:${candidate.path}`
  const isZeroBuildEsm = Boolean(candidate.main && /\.m?js$/i.test(candidate.main))
  return (
    <div className="grid min-w-0 content-start gap-5 px-4 py-5 sm:px-6 sm:py-6 lg:px-8" data-testid="local-provider-candidate-panel">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-ds-border-muted pb-5">
        <div className="flex min-w-0 items-start gap-3">
          <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl border ${
            candidate.valid
              ? 'border-amber-300/70 bg-amber-50/70 text-amber-700 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-300'
              : 'border-red-300/70 bg-red-50/70 text-red-700 dark:border-red-800/70 dark:bg-red-950/30 dark:text-red-300'
          }`}>
            <FolderCode className="h-6 w-6" strokeWidth={1.9} />
          </span>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-ds-faint">
              <span>{state.copy('本地扩展（待安装）', 'Local extension (not installed)')}</span>
              <span aria-hidden="true">/</span>
              <span className="truncate font-mono">{boundedPlainText(candidate.relativeDirectory, 128)}</span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2.5">
              <h2 className="min-w-0 truncate text-[26px] font-semibold leading-none tracking-[-0.02em] text-ds-ink">
                {boundedPlainText(candidate.displayName, 128)}
              </h2>
              <StatusPill tone={candidate.valid ? 'warning' : 'error'}>
                {candidate.valid ? state.copy('待安装', 'Ready to install') : state.copy('清单错误', 'Manifest invalid')}
              </StatusPill>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12.5px] text-ds-muted">
              {candidate.extensionId ? <span className="font-mono">{candidate.extensionId}</span> : null}
              {candidate.version ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>v{candidate.version}</span>
                </>
              ) : null}
              <span aria-hidden="true">·</span>
              <span>{state.copy(`${candidate.modelCount} 个声明模型`, `${candidate.modelCount} declared models`)}</span>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {candidate.valid ? (
            <>
              <button
                type="button"
                data-testid="local-provider-install-candidate"
                disabled={state.busyKey !== null || !state.workspaceRoot}
                onClick={() => void state.installFromDirectory(candidate.path, candidate.extensionId)}
                className={settingsButtonClass({ variant: 'primary' })}
              >
                {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" strokeWidth={2} />}
                {state.copy('审查权限并安装', 'Review & install')}
              </button>
              <button
                type="button"
                data-testid="local-provider-edit-candidate"
                onClick={() => void state.openEditInChat({
                  extensionId: candidate.extensionId,
                  displayName: candidate.displayName,
                  relativeDirectory: candidate.relativeDirectory
                })}
                className={settingsButtonClass()}
              >
                <MessageSquarePlus className="h-3.5 w-3.5" strokeWidth={1.9} />
                {state.copy('在对话中编辑', 'Edit in chat')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                data-testid="local-provider-repair-candidate"
                onClick={() => void state.openTroubleshootInChat({
                  extensionId: candidate.extensionId,
                  displayName: candidate.displayName,
                  relativeDirectory: candidate.relativeDirectory,
                  diagnosticError: candidate.error
                })}
                className={settingsButtonClass({ variant: 'primary' })}
              >
                <Sparkles className="h-3.5 w-3.5" strokeWidth={2} />
                {state.copy('在对话中修复', 'Fix in chat')}
              </button>
              <button
                type="button"
                data-testid="local-provider-install-candidate"
                disabled
                className={settingsButtonClass()}
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                {state.copy('审查权限并安装', 'Review & install')}
              </button>
            </>
          )}
          <button
            type="button"
            data-testid="local-provider-open-dir"
            onClick={() => void state.openDirectory(candidate.path)}
            className={settingsButtonClass()}
          >
            <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.9} />
            {state.copy('打开目录', 'Open folder')}
          </button>
        </div>
      </div>

      {state.notice ? <><InlineNoticeView notice={state.notice} /><TechnicalDetails state={state} detail={state.notice.detail} /></> : null}

      {candidate.valid && !state.notice ? (
        <div
          data-testid="local-provider-manifest-valid-banner"
          className="flex items-center gap-2 rounded-xl border border-emerald-300/70 bg-emerald-50/85 px-4 py-3 text-[12.5px] font-medium text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/30 dark:text-emerald-200"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={2} />
          <span>
            {state.copy('清单校验通过。请审查权限并安装，安装后将检查激活状态。', 'Manifest valid. Review and install to check activation.')}
          </span>
        </div>
      ) : !candidate.valid ? (
        <div>
          <InlineNoticeView notice={{ tone: 'error', message: state.copy('扩展清单校验失败，请在对话中修复。', 'Invalid manifest. Fix in chat.') }} />
          <TechnicalDetails state={state} detail={candidate.error} />
        </div>
      ) : null}

      <div className="rounded-xl border border-ds-border bg-ds-main/40 p-4 text-[12.5px] leading-6 text-ds-muted" data-testid="local-provider-manifest-summary">
        <div className="font-semibold text-ds-ink">{state.copy('清单信息', 'Manifest summary')}</div>
        <dl className="mt-2.5 grid gap-2 text-[12px]">
          <div className="grid gap-0.5 sm:grid-cols-[110px_minmax(0,1fr)] sm:gap-2">
            <dt className="text-ds-faint">{state.copy('入口文件', 'Entrypoint')}</dt>
            <dd className="min-w-0 break-all font-mono text-ds-ink">
              {candidate.main ? boundedPlainText(candidate.main, 160) : state.copy('未声明', 'Not declared')}
              {isZeroBuildEsm ? (
                <span className="ml-2 font-sans text-[11px] text-ds-faint">
                  {state.copy('（零构建 ESM）', '(zero-build ESM)')}
                </span>
              ) : null}
            </dd>
          </div>
          <div className="grid gap-0.5 sm:grid-cols-[110px_minmax(0,1fr)] sm:gap-2">
            <dt className="text-ds-faint">{state.copy('模型供应商', 'Providers')}</dt>
            <dd className="min-w-0 break-all font-mono text-ds-ink">
              {candidate.providerIds.length > 0 ? candidate.providerIds.join(', ') : state.copy('未声明', 'None')}
            </dd>
          </div>
          <div className="grid gap-0.5 sm:grid-cols-[110px_minmax(0,1fr)] sm:gap-2">
            <dt className="text-ds-faint">{state.copy('激活事件', 'Activation')}</dt>
            <dd className="min-w-0 break-all font-mono text-ds-muted">
              {candidate.activationEvents.length > 0 ? candidate.activationEvents.join(', ') : state.copy('未声明', 'None')}
            </dd>
          </div>
          <div className="grid gap-0.5 sm:grid-cols-[110px_minmax(0,1fr)] sm:gap-2">
            <dt className="text-ds-faint">{state.copy('申请权限', 'Permissions')}</dt>
            <dd className="min-w-0">
              {candidate.permissions.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {candidate.permissions.map((permission) => (
                    <span
                      key={permission}
                      className={`inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[11px] ${
                        permission.startsWith('network:')
                          ? 'border-accent/35 bg-accent/8 text-accent'
                          : 'border-ds-border-muted bg-ds-card text-ds-muted'
                      }`}
                    >
                      {permission}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="text-ds-faint">{state.copy('无额外权限', 'None')}</span>
              )}
            </dd>
          </div>
          <div className="grid gap-0.5 sm:grid-cols-[110px_minmax(0,1fr)] sm:gap-2">
            <dt className="text-ds-faint">{state.copy('本机目录', 'Directory')}</dt>
            <dd className="min-w-0 break-all font-mono text-[11.5px] text-ds-faint">{candidate.path}</dd>
          </div>
        </dl>
        {candidate.description ? <p className="mt-3 border-t border-ds-border-muted pt-2.5 text-[12px]">{boundedPlainText(candidate.description, 512)}</p> : null}
        <p className="mt-2.5 text-[11.5px] text-ds-faint">
          {state.copy(
            '仅保存在本机工作区，不上传、不共享。安装确认窗口由 Kun 主进程直接呈现，Agent 无法代为确认。',
            'Stored locally only—never uploaded or shared. Kun’s main process owns the install review window so Agents cannot approve it silently.'
          )}
        </p>
      </div>
    </div>
  )
}

function InstalledDetailPanel({
  state,
  item
}: {
  state: LocalProviderExtensionsState
  item: InstalledLocalProviderExtension
}): ReactElement {
  const [permissionEditorOpen, setPermissionEditorOpen] = useState(false)
  const [permissionDraft, setPermissionDraft] = useState<string[]>([])

  useEffect(() => {
    setPermissionEditorOpen(false)
    setPermissionDraft([])
  }, [item.key])

  const { entry, version } = item
  const isBusy = state.busyKey !== null
  const { kind, tone: statusTone, label: statusLabel, message, technical } = localProviderStatus(item, state.copy, state.busyKey)
  const gated = kind === 'trust' || kind === 'review'
  const retry = kind === 'failed' || kind === 'inactive'
  const showAccounts = ['account', 'binding', 'ready'].includes(kind)
  const { setRegistration } = state
  const onProviderReadyChange = useCallback((ready: boolean) => {
    setRegistration((old) => old?.key === item.key && old.ready === ready ? old : { key: item.key, ready })
  }, [item.key, setRegistration])
  const onRegistrationError = useCallback((error: string) => {
    setRegistration({ key: item.key, ready: false, error })
  }, [item.key, setRegistration])

  return (
    <div className="grid min-w-0 content-start gap-5 px-4 py-5 sm:px-6 sm:py-6 lg:px-8" data-testid="local-provider-detail-panel">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-ds-border-muted pb-5">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-ds-border-muted bg-ds-main/45 text-accent">
            <Puzzle className="h-6 w-6" strokeWidth={1.9} />
          </span>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-ds-faint">
              <span>{state.copy('本地扩展', 'Local extension')}</span>
              <span aria-hidden="true">/</span>
              <span className="truncate font-mono">{boundedPlainText(entry.id, 128)}</span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2.5">
              <h2 className="min-w-0 truncate text-[26px] font-semibold leading-none tracking-[-0.02em] text-ds-ink">
                {boundedPlainText(item.displayName, 128)}
              </h2>
              <StatusPill
                tone={statusTone}
                icon={statusTone === 'success'
                  ? <CheckCircle2 className="h-3 w-3" strokeWidth={2} />
                  : statusTone === 'error' || statusTone === 'warning'
                    ? <AlertCircle className="h-3 w-3" />
                    : undefined}
              >
                {statusLabel}
              </StatusPill>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12.5px] text-ds-muted">
              <span>v{boundedPlainText(version.version, 64)}</span>
              <span aria-hidden="true">·</span>
              <span>{state.copy(`${item.modelCount} 个模型`, `${item.modelCount} models`)}</span>
              {version.mutable ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{state.copy('本地开发模式', 'Local dev mode')}</span>
                </>
              ) : null}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {gated ? (
            <button
              type="button"
              data-testid={kind === 'trust' ? 'local-provider-trust' : 'local-provider-review'}
              disabled={isBusy || !state.workspaceRoot}
              onClick={() => void state.reviewPermissions(entry.id)}
              className={settingsButtonClass({ variant: 'primary' })}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {kind === 'trust' ? state.copy('信任并立即启用', 'Trust and enable') : state.copy('立即审核', 'Review now')}
            </button>
          ) : <div
            data-testid="local-provider-toggle-enable"
            className="inline-flex h-8 items-center gap-2 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-muted"
          >
            <span>{state.copy('启用', 'Enable')}</span>
            <Toggle
              ariaLabel={item.enabled ? state.copy('禁用本地扩展', 'Disable local extension') : state.copy('启用本地扩展', 'Enable local extension')}
              checked={item.enabled}
              disabled={isBusy || !state.workspaceRoot}
              onChange={() => void state.toggleEnabled(item)}
            />
          </div>}
          <button
            type="button"
            data-testid="local-provider-edit-in-chat"
            onClick={() => void state.openEditInChat({
              extensionId: entry.id,
              displayName: item.displayName,
              relativeDirectory: item.relativeDirectory
            })}
            className={settingsButtonClass()}
          >
            <MessageSquarePlus className="h-3.5 w-3.5" strokeWidth={1.9} />
            {state.copy('在对话中修改', 'Edit in chat')}
          </button>
          {version.mutable && !gated && !retry && item.enabled ? (
            <button
              type="button"
              data-testid="local-provider-reload"
              disabled={isBusy || !state.workspaceRoot}
              onClick={() => void state.reloadExtension(entry.id)}
              className={settingsButtonClass()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${state.busyKey === `reload:${entry.id}` ? 'animate-spin' : ''}`} strokeWidth={1.9} />
              {state.copy('热重载', 'Reload')}
            </button>
          ) : null}
          {!gated && state.workspaceRoot ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                setPermissionEditorOpen((open) => !open)
                setPermissionDraft(
                  (entry.workspaceGrantedPermissions ?? version.grantedPermissions).filter((permission) =>
                    version.requestedPermissions.includes(permission)
                  )
                )
              }}
              className={settingsButtonClass()}
            >
              <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.9} />
              {state.copy('权限', 'Permissions')}
            </button>
          ) : null}
          {item.relativeDirectory && version.path ? (
            <button
              type="button"
              data-testid="local-provider-open-installed-dir"
              onClick={() => void state.openDirectory(version.path!)}
              className={settingsButtonClass()}
            >
              <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.9} />
              {state.copy('打开目录', 'Open folder')}
            </button>
          ) : null}
          <button
            type="button"
            data-testid="local-provider-uninstall"
            disabled={isBusy}
            onClick={() => void state.uninstallExtension(item)}
            className={settingsButtonClass({ variant: 'danger' })}
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} />
            {state.copy('卸载', 'Uninstall')}
          </button>
        </div>
      </div>

      {state.notice && state.notice.detail !== technical ? (
        <div><InlineNoticeView notice={state.notice} /><TechnicalDetails state={state} detail={state.notice.detail} /></div>
      ) : null}

      {retry ? (
        <div
          role="alert"
          data-testid="local-provider-runtime-error"
          className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-red-300/75 bg-red-50/90 px-4 py-3 text-[12.5px] leading-5 text-red-900 dark:border-red-800/70 dark:bg-red-950/35 dark:text-red-100"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-300" />
            <div className="min-w-0 break-words">
              <div className="font-semibold">
                {message}
              </div>
              <TechnicalDetails state={state} detail={technical} />
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="local-provider-error-reload"
                disabled={isBusy}
                onClick={() => void (version.mutable ? state.reloadExtension(entry.id) : state.retryActivation(item.key))}
                className={settingsButtonClass({ size: 'compact' })}
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.9} />
                {state.copy('重试激活', 'Retry activation')}
              </button>
            <button
              type="button"
              data-testid="local-provider-error-troubleshoot"
              onClick={() => void state.openTroubleshootInChat({
                extensionId: entry.id,
                displayName: item.displayName,
                relativeDirectory: item.relativeDirectory,
                diagnosticError: technical
              })}
              className={settingsButtonClass({ size: 'compact', variant: 'primary' })}
            >
              <Sparkles className="h-3.5 w-3.5" strokeWidth={2} />
              {state.copy('在对话中修复', 'Fix in chat')}
            </button>
          </div>
        </div>
      ) : (
        <div>
          {statusTone === 'warning' ? (
            <div role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">{message}</div>
          ) : <InlineNoticeView notice={{ tone: statusTone === 'success' ? 'success' : 'info', message }} />}
          <TechnicalDetails state={state} detail={technical} />
        </div>
      )}

      <div className="rounded-xl border border-ds-border bg-ds-main/40 px-4 py-3 text-[12px] text-ds-muted">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-ds-ink">{state.copy('扩展源码位置', 'Extension source')}</span>

        </div>
        {version.path ? (
          <div className="mt-1 break-all font-mono text-[11.5px] text-ds-faint">{version.path}</div>
        ) : null}
        {version.requestedPermissions.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-ds-faint">
            <span>{state.copy('请求权限：', 'Requested permissions:')}</span>
            {version.requestedPermissions.map((permission) => (
              <span
                key={permission}
                className={`rounded border px-1.5 py-0.5 font-mono ${
                  permission.startsWith('network:')
                    ? 'border-accent/30 bg-accent/8 text-accent'
                    : 'border-ds-border-muted bg-ds-card text-ds-muted'
                }`}
              >
                {permission}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      {!gated && permissionEditorOpen && state.workspaceRoot ? (
        <div className="rounded-xl border border-ds-border bg-ds-main/60 p-4">
          <div className="text-[12.5px] font-semibold text-ds-ink">
            {state.copy('授予工作区权限', 'Granted workspace permissions')}
          </div>
          <div className="mt-2.5 grid gap-1.5">
            {version.requestedPermissions.map((permission) => (
              <label key={permission} className="flex items-center gap-2 text-[12px] text-ds-muted">
                <input
                  type="checkbox"
                  checked={permissionDraft.includes(permission)}
                  disabled={isBusy}
                  onChange={() => setPermissionDraft((current) =>
                    current.includes(permission)
                      ? current.filter((candidate) => candidate !== permission)
                      : [...current, permission].sort()
                  )}
                />
                <span className="font-mono">{permission}</span>
              </label>
            ))}
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPermissionEditorOpen(false)}
              className={settingsButtonClass({ size: 'compact' })}
            >
              {state.copy('取消', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void state.applyPermissions(item, permissionDraft).then((ok) => {
                if (ok) setPermissionEditorOpen(false)
              })}
              className={settingsButtonClass({ size: 'compact', variant: 'primary' })}
            >
              {state.copy('保存权限', 'Save permissions')}
            </button>
          </div>
        </div>
      ) : null}

      {showAccounts ? <ExtensionAccountManagement
        key={`${item.key}:${version.version}:${version.generation}:${state.workspaceRoot}`}
        extensionId={entry.id}
        onProviderReadyChange={onProviderReadyChange}
        onRegistrationError={onRegistrationError}
        version={version}
        workspaceRoot={state.workspaceRoot}
        disabled={isBusy}
        copy={state.copy}
        onChanged={() => {
          void state.refresh()
          state.syncComposerModels()
        }}
      /> : null}
    </div>
  )
}

export function LocalExtensionProviderDetailPanel({
  state,
  selection
}: {
  state: LocalProviderExtensionsState
  selection: LocalProviderSelection
}): ReactElement {
  return selection.kind === 'candidate'
    ? <CandidateDetailPanel state={state} candidate={selection.item} />
    : <InstalledDetailPanel state={state} item={selection.item} />
}
