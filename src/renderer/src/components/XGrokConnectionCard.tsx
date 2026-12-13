import { useEffect, useState, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { GROK_CLI_DOCS_URL, GROK_CLI_MIN_VERSION, X_GROK_APP_ID, type XGrokAuthorization } from '@shared/x-grok'
import { cancelXAuthorization, checkApp, connectApp, disconnectApp, fetchAppConnection, pollXAuthorization,
  type AppConnectionView } from '../agent/app-connections-client'
import { settingsButtonClass } from './settings-button'

const button = settingsButtonClass({ variant: 'secondary', className: 'h-7 px-2 text-[11px]' })
const primary = settingsButtonClass({ variant: 'primary', className: 'h-7 px-2 text-[11px]' })
const installGuide = 'https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/01-getting-started.md#installation'
// The official installers can default to a newer major release.
const installVersion = '1.0.106'
const unixInstall = `curl -fsSL https://x.ai/cli/install.sh | bash -s -- ${installVersion}`
const installCommands: Partial<Record<string, string>> = {
  darwin: unixInstall,
  linux: unixInstall,
  win32: `$env:GROK_VERSION = '${installVersion}'; irm https://x.ai/cli/install.ps1 | iex`
}
const errorKeys: Record<string, string> = {
  login_timeout: 'roomsXLoginExpired', login_failed: 'roomsXLoginFailed',
  sign_in_required: 'roomsXReconnect', credential_store_unavailable: 'roomsXCredentialError'
}

function openExternal(event: MouseEvent<HTMLAnchorElement>) {
  if (!window.kunGui?.openExternal) return
  event.preventDefault()
  void window.kunGui.openExternal(event.currentTarget.href)
}

export function XGrokConnectionCard({ initialConnection }: { initialConnection?: AppConnectionView }) {
  const { t } = useTranslation('common')
  const [connection, setConnection] = useState(initialConnection)
  const [challenge, setChallenge] = useState<XGrokAuthorization>()
  const [busy, setBusy] = useState(false)
  const [requestError, setRequestError] = useState(false)
  const [copiedValue, setCopiedValue] = useState<string>()
  const pendingId = connection?.pendingAttemptId

  useEffect(() => {
    if (initialConnection) {
      setConnection(initialConnection)
      setRequestError(false)
      return
    }
    let active = true
    void fetchAppConnection(X_GROK_APP_ID).then((value) => { if (active) setConnection(value) },
      () => { if (active) setRequestError(true) })
    return () => { active = false }
  }, [initialConnection])

  useEffect(() => {
    if (!pendingId) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const attempt = await pollXAuthorization(pendingId)
        if (!active) return
        if (attempt.status === 'pending') {
          setChallenge(attempt)
          setRequestError(false)
        } else {
          const value = await fetchAppConnection(X_GROK_APP_ID)
          if (active) {
            setConnection(value)
            setRequestError(false)
          }
          return
        }
      } catch {
        if (!active) return
        // The runtime may have restarted or the attempt was cancelled from another window.
        const value = await fetchAppConnection(X_GROK_APP_ID).catch(() => undefined)
        if (!active) return
        if (value) setConnection(value)
        setRequestError(!value)
        if (value && value.pendingAttemptId !== pendingId) return
      }
      if (active) timer = setTimeout(() => void poll(), 1200)
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [pendingId])

  const act = async (work: () => Promise<AppConnectionView>) => {
    setBusy(true)
    setRequestError(false)
    try { setConnection(await work()) }
    catch { setRequestError(true) }
    finally { setBusy(false) }
  }
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedValue(value)
      setRequestError(false)
    } catch { setRequestError(true) }
  }
  const device = pendingId && challenge?.id === pendingId ? challenge : undefined
  const code = device?.userCode
  const connected = connection?.accountStatus === 'connected'
  const unavailable = connection?.accountStatus === 'unavailable' || connection?.platformSupported === false
  const errorKey = connection?.errorCode && errorKeys[connection.errorCode]
  const missingCli = connection?.installed === false
  const incompatibleCli = connection?.installed === true && connection.errorCode === 'unsupported_cli'
  const showSetup = !unavailable && !pendingId && (missingCli || incompatibleCli)
  const platform = typeof window === 'undefined' ? undefined : window.kunGui?.platform
  const installCommand = showSetup && missingCli && platform ? installCommands[platform] : undefined

  return <article aria-label="X (Grok CLI)" className="space-y-2 rounded-lg border border-ds-border bg-ds-card p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="text-[13px] font-semibold text-ds-ink">X (Grok CLI)</h3>
        <p className="text-xs text-ds-muted">{t('roomsXDescription')}</p>
      </div>
      {connected ? <span className="text-xs text-emerald-700 dark:text-emerald-300">{t('roomsAppConnected', { name: 'X' })}</span> : null}
    </div>

    {requestError ? <p role="alert" className="text-xs text-red-600 dark:text-red-400">{t('roomsXRequestFailed')}</p> : null}
    {errorKey ? <p role="status" className="text-xs text-red-600 dark:text-red-400">{t(errorKey)}</p> : null}
    {unavailable ? <p className="text-xs text-ds-muted">{t('roomsXUnavailable')}</p> : null}
    {showSetup ? <div className="space-y-2 rounded-md bg-ds-subtle p-2.5">
      <p role="status" className="text-xs text-ds-ink">{t(missingCli ? 'roomsXNeedsCli' : 'roomsXUnsupportedCli', { version: GROK_CLI_MIN_VERSION })}</p>
      {installCommand ? <>
        <p className="text-xs text-ds-muted">{t(platform === 'win32' ? 'roomsXInstallPowerShell' : 'roomsXInstallTerminal')}</p>
        <code className="block select-all break-all rounded bg-ds-card p-2 text-[11px] leading-relaxed text-ds-ink">{installCommand}</code>
      </> : null}
      <div className="flex flex-wrap gap-2">
        {installCommand ? <button type="button" className={primary} onClick={() => void copy(installCommand)}>
          {t(copiedValue === installCommand ? 'roomsXCodeCopied' : 'roomsXCopyInstallCommand')}
        </button> : null}
        <a className={button} href={incompatibleCli ? GROK_CLI_DOCS_URL : installGuide} rel="noreferrer" target="_blank" onClick={openExternal}>
          {t(incompatibleCli ? 'roomsXVersionGuide' : 'roomsXInstallCli')}
        </a>
      </div>
    </div> : null}
    {pendingId ? <div className="flex flex-wrap items-center gap-2" aria-live="polite">
      {device?.verificationUrl && code ? <>
        <a className={primary} href={device.verificationUrl} rel="noreferrer" target="_blank" onClick={openExternal}>{t('roomsXOpenLogin')}</a>
        <code className="select-all rounded bg-ds-hover px-2 py-1 text-xs text-ds-ink" aria-label={t('roomsXDeviceCode')}>{code}</code>
        <button type="button" className={button} onClick={() => void copy(code)}>
          {t(copiedValue === code ? 'roomsXCodeCopied' : 'roomsXCopyCode')}
        </button>
      </> : <span className="text-xs text-ds-muted">{t('roomsXWaitingForCode')}</span>}
      <button type="button" className={button} disabled={busy} onClick={() => void act(async () => {
        await cancelXAuthorization(pendingId)
        return fetchAppConnection(X_GROK_APP_ID)
      })}>{t('roomsXCancelLogin')}</button>
    </div> : <div className="flex flex-wrap items-center gap-2">
      {connection?.installed && !connected && !unavailable ? <button type="button" className={primary} disabled={busy} onClick={() => void act(async () => {
        await connectApp(X_GROK_APP_ID)
        return fetchAppConnection(X_GROK_APP_ID)
      })}>{t(connection.accountStatus === 'error' ? 'roomsAppsReconnect' : 'roomsAppsAuthorize')}</button> : null}
      {connected ? <button type="button" className={button} disabled={busy} onClick={() => void act(() => disconnectApp(X_GROK_APP_ID))}>
        {t('roomsXDisconnect')}
      </button> : null}
      {!connection && !requestError ? <span className="text-xs text-ds-muted">{t('roomsLoading')}</span> :
        <button type="button" className={button} disabled={busy} onClick={() => void act(() => checkApp(X_GROK_APP_ID))}>
          {t(showSetup && missingCli ? 'roomsXRecheckCli' : 'roomsRefresh')}
        </button>}
    </div>}
  </article>
}
