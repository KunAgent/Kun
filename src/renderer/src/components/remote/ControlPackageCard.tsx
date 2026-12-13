import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDownToLine, ArrowRight, ArrowUp, Check, ChevronRight, CircleAlert, CircleCheck,
  Clock3, LoaderCircle, Package, RefreshCw, ShieldCheck
} from 'lucide-react'
import { CONTROL_PACKAGE_MEMBERSHIP_REQUIRED, type ControlPackageStatus } from '@shared/control-package'

const labels: Record<string, [string, string]> = {
  starting: ['正在准备控制包', 'Preparing control package'], ready: ['已就绪', 'Ready'],
  not_installed: ['尚未安装', 'Not installed'], checking: ['正在检查更新', 'Checking for updates'],
  available: ['有可用更新', 'Update available'],
  downloading: ['正在后台下载', 'Downloading in the background'], verifying: ['正在校验控制包', 'Verifying control package'],
  waiting_for_idle: ['已下载，等待空闲', 'Downloaded. Waiting for idle'],
  activating: ['正在启用新版本', 'Activating update'], rolling_back: ['正在恢复上一版', 'Restoring previous version'],
  rolled_back: ['已恢复上一版本', 'Previous version restored'], disabled: ['控制包暂不可用', 'Control package unavailable']
}
const errors: Record<string, [string, string]> = {
  CONTROL_UPDATES_NOT_CONFIGURED: ['此安装尚未配置官方控制包下载源，请升级 Kun 后重试。', 'The official control package source is not configured. Update Kun and retry.'],
  CONTROL_NO_COMPATIBLE_RELEASE: ['暂时没有适合此客户端的更新。', 'No compatible update is available.'],
  CONTROL_HOST_UPGRADE_REQUIRED: ['请先升级 Kun 客户端。', 'Update Kun before installing this package.'],
  CONTROL_VIEWER_UPGRADE_REQUIRED: ['此包不包含兼容的电脑控制窗口，请检查控制包更新。', 'This package has no compatible desktop viewer. Check for package updates.'],
  CONTROL_VIEWER_START_TIMEOUT: ['控制窗口启动检查超时，请检查更新后重试。', 'The desktop viewer startup check timed out. Check for updates and retry.'],
  CONTROL_VIEWER_START_FAILED: ['控制窗口启动失败，请检查更新后重试。', 'The desktop viewer could not start. Check for package updates and retry.'],
  CONTROL_VIEWER_API_MISMATCH: ['此控制窗口与客户端不兼容，请检查更新。', 'The viewer is incompatible with this client. Check for updates.'],
  CONTROL_RELEASE_REVOKED: ['此控制包已停用，请安装安全更新。', 'This release is disabled. Install a safe update.'],
  CONTROL_CLEANUP_UNCONFIRMED: ['远控或传输尚未完全结束，请等待后重试。', 'Remote control or transfers have not fully finished. Wait and try again.'],
  CONTROL_DISK_SPACE_REQUIRED: ['磁盘空间不足，请清理后重试。', 'Free disk space and try again.'],
  CONTROL_ROLLBACK_UNAVAILABLE: ['未能恢复可用版本，请重新检查更新。', 'A working version could not be restored. Check for updates again.']
}
const accessErrors: Record<string, [string, string]> = {
  [CONTROL_PACKAGE_MEMBERSHIP_REQUIRED]: ['远程控制包下载和更新需要 Plus、Pro 或 Max 会员。', 'Downloading or updating the control package requires Plus, Pro or Max.'],
  LOGIN_REQUIRED: ['请先登录 Kun 账号。', 'Sign in to Kun first.'],
  ENTITLEMENTS_UNAVAILABLE: ['暂时无法确认会员权益，请稍后重试。', 'Could not verify membership. Try again later.'],
  ACCOUNT_CHANGED: ['账号已切换，请重新检查更新。', 'The account changed. Check for updates again.']
}
const workingPhases = ['starting', 'checking', 'downloading', 'verifying', 'activating', 'rolling_back']
const updatePhases = ['downloading', 'verifying', 'waiting_for_idle', 'activating']
type Operation = 'check' | 'install' | 'apply'

const focusClass = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const buttonBase = `inline-flex max-w-full items-center justify-center gap-1.5 rounded-control px-3 py-1.5 leading-4 [overflow-wrap:anywhere] ${focusClass}`
const buttonClass = `${buttonBase} min-h-8 border border-ds-border-strong text-[12px] font-medium text-ds-ink motion-safe:transition-colors enabled:hover:bg-ds-hover disabled:cursor-not-allowed disabled:text-ds-muted`
const primaryClass = `${buttonBase} min-h-[34px] w-full bg-control text-[13px] font-semibold text-control-foreground motion-safe:transition-opacity hover:opacity-90`
const noteClass = 'text-[12px] leading-[18px] text-ds-muted'
const tones = {
  neutral: 'bg-ds-hover text-ds-muted',
  accent: 'bg-accent-soft text-[color:color-mix(in_srgb,var(--ds-accent)_70%,var(--ds-text))]',
  success: 'bg-ds-success-soft text-[color:color-mix(in_srgb,var(--ds-success)_70%,var(--ds-text))]',
  danger: 'bg-ds-danger-soft text-[color:color-mix(in_srgb,var(--ds-danger)_70%,var(--ds-text))]'
}

export function ControlPackageCard({ zh, popover }: { zh: boolean; popover?: { titleId: string; closeButton: ReactNode } }) {
  const api = window.kunGui?.mobileLink?.controlPackage
  const [status, setStatus] = useState<ControlPackageStatus>()
  const [busy, setBusy] = useState<Operation | null>(null)
  const [failure, setFailure] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const [checked, setChecked] = useState(false)
  const [completed, setCompleted] = useState<{ version: string; from?: string }>()
  const previous = useRef<ControlPackageStatus | undefined>(undefined)
  const updateOrigin = useRef<{ version?: string } | undefined>(undefined)
  const lifecycle = useRef({ active: false }), reads = useRef(0), running = useRef(false)
  const receive = useCallback((next: ControlPackageStatus) => {
    if (updatePhases.includes(next.phase)) updateOrigin.current ??= { version: previous.current?.version ?? next.version }
    if (next.phase === 'ready') {
      const origin = updateOrigin.current
      if (origin && next.version && !next.error && origin.version !== next.version) {
        setCompleted({ version: next.version, from: origin.version })
        setFailure('')
      }
      updateOrigin.current = undefined
    } else {
      setCompleted(undefined)
      if (['rolled_back', 'rolling_back', 'disabled', 'not_installed'].includes(next.phase)) updateOrigin.current = undefined
    }
    previous.current = next
    setStatus(next)
    setLoadFailed(false)
  }, [])
  useEffect(() => {
    if (!api) return
    const current = { active: true }
    lifecycle.current = current
    async function refresh() {
      const read = ++reads.current
      try {
        const next = await api!.status()
        if (current.active && read === reads.current) receive(next)
      } catch {
        if (current.active && read === reads.current) setLoadFailed(true)
      }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), 2000)
    return () => { current.active = false; clearInterval(timer) }
  }, [api, receive])
  if (!api) return null
  const text = (cn: string, en: string) => zh ? cn : en
  const index = zh ? 0 : 1
  const serverPhase = status?.phase ?? (loadFailed ? 'disabled' : 'starting')
  const phase = busy === 'check' && !workingPhases.includes(serverPhase) ? 'checking'
    : busy === 'install' && !workingPhases.includes(serverPhase) && serverPhase !== 'waiting_for_idle' ? 'downloading' : serverPhase
  const pending = Boolean(busy) || workingPhases.includes(phase)
  const needsInstall = Boolean(status && !status.version)
  const rolledBack = phase === 'rolled_back' && Boolean(status?.version)
  const done = phase === 'ready' && !status?.error ? completed : undefined
  const compact = phase === 'ready' && !status?.error && !failure && !loadFailed && !done && !status?.candidateVersion
  const canInstall = !pending && (phase === 'not_installed' || phase === 'available' || (phase === 'ready' && Boolean(status?.candidateVersion)))
  const message = (status?.error && (errors[status.error]?.[index] ?? (!rolledBack && phase !== 'rolling_back'
    ? needsInstall ? text('控制包下载或校验未完成，请检查网络后重试。', 'The package download or verification did not finish. Check your connection and retry.')
      : text('更新未完成，请重新检查更新后重试。', 'The update did not finish. Check for updates and retry.') : ''))) || failure
    || (loadFailed ? text('无法获取控制包状态，请重试。', 'Could not read the control package status. Try again.') : '')
  const reconnect = text('生效时远程连接会短暂重连，已提交的任务继续运行。', 'Connections briefly reconnect when the update activates. Accepted tasks keep running.')
  async function run(operation: Operation) {
    const current = lifecycle.current
    if (running.current || pending || !current.active) return
    running.current = true
    ++reads.current
    setBusy(operation); setFailure(''); setChecked(false); setCompleted(undefined)
    if (operation !== 'check') updateOrigin.current = { version: status?.version }
    try {
      const next = await api![operation]()
      if (!current.active) return
      ++reads.current
      if (operation !== 'check' && next.phase === 'ready') updateOrigin.current ??= { version: status?.version }
      receive(next)
      if (operation === 'check') setChecked(next.phase === 'ready' && !next.error && !next.candidateVersion)
    } catch (error) {
      if (!current.active) return
      const code = Object.keys(accessErrors).find(code => error instanceof Error && error.message.includes(code))
      setFailure(code ? accessErrors[code][index] : operation === 'install'
        ? text('下载或安装未完成，请检查网络后重试；其他功能可继续使用。', 'Download or installation did not finish. Check your connection and retry. Other features remain available.')
        : text('操作未完成，请查看状态后重试。', 'The operation did not finish. Check the status and retry.'))
      const read = ++reads.current
      try {
        const next = await api!.status()
        if (current.active && read === reads.current) receive(next)
      } catch { /* The operation error stays visible if the status refresh also fails. */ }
    } finally {
      if (current.active) { running.current = false; setBusy(null) }
    }
  }
  const title = text('远程控制包', 'Remote control package')
  const checking = phase === 'checking'
  const inlineCheck = compact || (checking && !status?.candidateVersion && !message)
  const showUpdateOffer = phase === 'available' || (phase === 'ready' && canInstall && !message)
  const failed = rolledBack || phase === 'disabled'
  const updating = updatePhases.includes(phase)
  const waiting = phase === 'waiting_for_idle'
  const tone = done ? 'success' : failed || message ? 'danger' : showUpdateOffer || updating ? 'accent' : 'neutral'
  const badgeTone = showUpdateOffer ? 'accent' : done ? 'success' : failed ? 'danger' : 'neutral'
  const Icon = done ? CircleCheck : failed || message ? CircleAlert : showUpdateOffer ? ArrowUp
    : phase === 'downloading' ? ArrowDownToLine : phase === 'verifying' ? ShieldCheck
      : waiting ? Clock3 : phase === 'activating' || phase === 'rolling_back' ? RefreshCw : Package
  const badge = done ? text('更新完成', 'Updated') : failed ? text('更新未完成', 'Update incomplete')
    : showUpdateOffer ? labels.available[index] : phase === 'not_installed' ? labels.not_installed[index]
      : waiting ? text('等待生效', 'Waiting to activate') : pending && !inlineCheck ? text('处理中', 'In progress') : ''
  const phaseLabel = done ? text(`已启用 v${done.version}`, `v${done.version} is active`) : labels[phase]?.[index] ?? labels.disabled[index]
  const current = done?.from ?? status?.version
  const next = done ? (done.from ? done.version : undefined)
    : phase === 'rolling_back' || phase === 'rolled_back' ? undefined : status?.candidateVersion
  const step = phase === 'downloading' ? 0 : phase === 'verifying' ? 1 : 2
  const checkButton = <button type="button" className={buttonClass} disabled={pending} onClick={() => void run('check')}>
    {checking ? <LoaderCircle size={14} className="shrink-0 motion-safe:animate-spin" aria-hidden /> : null}
    {checking ? text('检查中…', 'Checking…') : rolledBack || message ? text('重新检查更新', 'Check for updates again') : text('检查更新', 'Check for updates')}
  </button>
  const action = done ? <button type="button" className={buttonClass} onClick={() => setCompleted(undefined)}>{text('完成', 'Done')}</button>
    : waiting ? <button type="button" className={buttonClass} disabled={pending} onClick={() => void run('apply')}>
      {busy === 'apply' ? text('正在重新检查…', 'Rechecking…') : text('重新检查空闲状态', 'Recheck idle state')}
    </button>
      : canInstall ? <button type="button" className={primaryClass} onClick={() => void run('install')}>
        <ArrowDownToLine size={14} className="shrink-0" aria-hidden />
        {needsInstall ? text('下载控制包', 'Download package') : text('下载并更新', 'Download and update')}
      </button>
        : !updating && phase !== 'rolling_back' ? checkButton : null

  return <section
    className={popover ? undefined : `rounded-card border border-ds-border-muted bg-ds-card ${inlineCheck ? 'px-3 py-2.5' : 'p-4'}`}
    aria-label={popover ? undefined : title}
  >
    <header className={`flex gap-2.5 ${popover ? 'items-start' : 'items-center'}`}>
      {!popover ? <span className={`grid size-8 shrink-0 place-items-center rounded-control ${tones[tone]}`}>
        <Icon size={16} aria-hidden />
      </span> : null}
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
        <div className="min-w-0 flex-auto [overflow-wrap:anywhere]">
          <h3 id={popover?.titleId} className="text-[13px] font-semibold leading-[18px] text-ds-ink">{title}</h3>
          {current || next || inlineCheck ? <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] leading-4 text-ds-muted">
            {compact ? <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-ds-success" /> : null}
            {current ? <span className="min-w-0 font-mono tabular-nums">
              {next ? <span className="sr-only">{done ? text('上一版本 ', 'Previous version ') : text('当前版本 ', 'Current version ')}</span> : null}v{current}
            </span> : null}
            {next ? <>
              {current ? <ArrowRight size={12} className="shrink-0" aria-hidden /> : null}
              <span className="min-w-0 font-mono font-semibold tabular-nums text-ds-ink">
                <span className="sr-only">{done ? text('当前版本 ', 'Current version ') : text('新版本 ', 'New version ')}</span>v{next}
              </span>
            </> : null}
            {rolledBack ? <span>· {text('可继续使用', 'Ready to use')}</span> : null}
            {inlineCheck ? <span role="status">{checking ? phaseLabel : checked ? text('已是最新版本', 'Up to date') : labels.ready[index]}</span> : null}
          </div> : null}
        </div>
        {badge ? <span role={showUpdateOffer || phase === 'not_installed' ? 'status' : undefined}
          className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-[3px] text-[11px] font-semibold leading-4 [overflow-wrap:anywhere] ${tones[badgeTone]}`}>
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />{badge}
        </span> : null}
        {inlineCheck ? checkButton : null}
      </div>
      {popover?.closeButton}
    </header>
    {!inlineCheck ? <div className="mt-3 space-y-3">
      {!showUpdateOffer && phase !== 'not_installed' ? <p role="status" className="text-[13px] font-semibold leading-[18px] text-ds-ink">{phaseLabel}</p> : null}
      {updating ? <ol className="grid grid-cols-3 gap-1.5" aria-label={text('更新步骤', 'Update steps')}>
        {[text('下载', 'Download'), text('校验', 'Verify'), waiting ? text('等待生效', 'Waiting to activate') : text('生效', 'Activate')].map((label, position) => {
          const active = position === step
          const finished = position < step
          return <li key={position} aria-current={active ? 'step' : undefined} className="min-w-0">
            <div
              role={active && !waiting ? 'progressbar' : undefined}
              aria-label={active && !waiting ? phaseLabel : undefined}
              aria-hidden={!active || waiting ? true : undefined}
              className={`h-1 rounded-full ${finished ? 'bg-accent' : active
                ? `border border-accent bg-accent-soft ${waiting ? '' : 'motion-safe:animate-pulse'}`
                : 'bg-ds-hover'}`}
            />
            <span className={`mt-1.5 flex items-start gap-1 text-[11px] leading-4 [overflow-wrap:anywhere] ${active ? 'font-semibold text-ds-ink' : 'text-ds-muted'}`}>
              {finished ? <><Check size={12} className="mt-0.5 shrink-0 text-accent" aria-hidden /><span className="sr-only">{text('已完成：', 'Completed: ')}</span></> : null}{label}
            </span>
          </li>
        })}
      </ol> : null}
      {showUpdateOffer ? <p className={noteClass}>{text('可在后台下载。', 'Downloads in the background. ')}{reconnect}</p> : null}
      {phase === 'not_installed' ? <p className={noteClass}>{text('联网下载后即可使用远控，后续可单独更新控制包。', 'Download once while online to use remote control, then update this package independently.')}</p> : null}
      {updating ? <div className={`space-y-1 ${noteClass}`}>
        <p>{phase === 'downloading' ? text('当前远程连接可继续使用。', 'Your current remote connection can stay in use.')
          : phase === 'verifying' ? text('校验完成后，在空闲时启用新版本。', 'The update will activate when idle after verification.')
            : waiting ? text('远控和文件传输结束后，将启用新版本。', 'The update will activate after remote sessions and file transfers finish.') : reconnect}</p>
        {waiting ? <p>{reconnect}</p> : null}
      </div> : null}
      {phase === 'rolling_back' ? <p className={noteClass}>{text('恢复期间请稍候，完成后会显示结果。', 'Please wait while the previous version is restored.')}</p> : null}
      {rolledBack ? <p className={noteClass}>{text('新版本未能启用，已回退至上一版控制包。你可以重新检查更新后重试。', 'The new version could not be activated. The previous package was restored. Check for updates to retry.')}</p> : null}
      {done ? <p className={noteClass}>{text('控制包已就绪，可继续使用远程访问。', 'The control package is ready for remote access.')}</p> : null}
      {message ? <p role="alert" className={`flex items-start gap-2 rounded-control px-2.5 py-2 text-[12px] leading-[18px] [overflow-wrap:anywhere] ${tones.danger}`}>
        <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
        <span className="min-w-0">{message}</span>
      </p> : null}
      {action ? <div>{action}</div> : null}
      {showUpdateOffer ? <details className={`group border-t border-ds-border-muted pt-1 ${noteClass}`}>
        <summary className={`flex min-h-8 cursor-pointer list-none items-center justify-between gap-2 rounded-md px-1 hover:text-ds-ink [&::-webkit-details-marker]:hidden ${focusClass}`}>
          {text('更新如何生效？', 'How does the update activate?')}
          <ChevronRight size={14} className="shrink-0 group-open:rotate-90 motion-safe:transition-transform" aria-hidden />
        </summary>
        <p className="px-1 pb-1 pt-0.5">{text('下载后自动校验；若正在远控或传输，等待结束后再启用新版本。无需退出当前会话。', 'The download is verified automatically. Active remote sessions and transfers finish before activation. You do not need to exit this conversation.')}</p>
      </details> : null}
    </div> : null}
  </section>
}
