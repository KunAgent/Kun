import type { ReactElement } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { KubaiRefresh as RefreshCw, KubaiSend as Send } from '../icons/kubai-main-icons'
import type {
  ClawImAgentProfileV1,
  ClawImChannelV1,
  ClawImPlatformCredentialV1,
  ClawImProvider,
  ClawImSettingsV1,
  ClawModel
} from '@shared/app-settings'
import type { ClawImInstallPollResult, ClawImInstallQrResult } from '@shared/kun-gui-api'
import {
  type ClawInstallQrState,
  type ClawInstallTarget,
  clawInstallTargetLabel,
  formatClawInstallError
} from './SidebarClawDialogHelpers'
import { ClawProviderLogo } from './SidebarClaw'

export type AddClawPhoneChannel = (
  provider: ClawImProvider,
  agentProfile: ClawImAgentProfileV1,
  platformCredential: ClawImPlatformCredentialV1,
  options: {
    model: ClawModel
    enabled: boolean
    im: Partial<ClawImSettingsV1>
    preserveRoute?: boolean
  }
) => Promise<void>

export type Props = {
  channels: ClawImChannelV1[]
  onAddProvider: AddClawPhoneChannel
  leftSidebarCollapsed: boolean
  onToggleSidebar: () => void
}

export type FeishuInstallRequest = {
  provider: 'feishu'
  options: { isLark: boolean }
}

export type WeixinInstallRequest = {
  provider: 'weixin'
  options?: { isLark?: boolean }
}

export type ConnectPhoneInstallRequest = FeishuInstallRequest | WeixinInstallRequest

export const CONNECT_PHONE_TARGETS: readonly ClawInstallTarget[] = ['feishu', 'lark', 'weixin', 'telegram']

export const INITIAL_QR_STATE: ClawInstallQrState = {
  status: 'idle',
  url: '',
  deviceCode: '',
  userCode: '',
  timeLeft: 0,
  error: ''
}

export function connectPhoneProviderForTarget(target: ClawInstallTarget): ClawImProvider {
  if (target === 'telegram') return 'telegram'
  return target === 'weixin' ? 'weixin' : 'feishu'
}

export function hasEnabledClawPhoneChannel(
  channels: ClawImChannelV1[],
  provider?: ClawImProvider
): boolean {
  return channels.some((channel) =>
    (provider ? channel.provider === provider : true) && channel.enabled
  )
}

export function hasClawPhoneChannel(
  channels: ClawImChannelV1[],
  provider?: ClawImProvider
): boolean {
  return provider
    ? channels.some((channel) => channel.provider === provider)
    : channels.length > 0
}

export function connectPhoneInstallRequestOptions(
  target: ClawInstallTarget
): ConnectPhoneInstallRequest {
  if (target === 'weixin') {
    return { provider: 'weixin' }
  }
  return {
    provider: 'feishu',
    options: { isLark: target === 'lark' }
  }
}

export function createTelegramCredential(
  botToken: string,
  allowedChatIds: string,
  botUsername?: string,
  createdAt: string = new Date().toISOString()
): ClawImPlatformCredentialV1 {
  return {
    kind: 'telegram',
    botToken,
    allowedChatIds,
    ...(botUsername ? { botUsername } : {}),
    createdAt
  }
}

export function createConnectPhoneAgentProfile(): ClawImAgentProfileV1 {
  return {
    name: 'kun',
    description: '',
    identity: '',
    personality: '',
    userContext: '',
    replyRules: ''
  }
}

export function createConnectPhoneChannelOptions(provider: ClawImProvider = 'feishu'): {
  model: ClawModel
  enabled: boolean
  im: Partial<ClawImSettingsV1>
} {
  return {
    model: 'auto',
    enabled: true,
    im: {
      enabled: true,
      provider
    }
  }
}

export function createConnectPhoneCredential(
  poll: Extract<ClawImInstallPollResult, { done: true }>,
  createdAt: string = new Date().toISOString()
): ClawImPlatformCredentialV1 {
  if (poll.kind === 'weixin') {
    return {
      kind: poll.kind,
      accountId: poll.accountId,
      sessionKey: poll.sessionKey,
      createdAt
    }
  }
  return {
    kind: poll.kind,
    appId: poll.appId,
    appSecret: poll.appSecret,
    domain: poll.domain,
    createdAt
  }
}

export function surfaceButtonClass(extra = ''): string {
  return `inline-flex items-center justify-center gap-2 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[12.5px] font-semibold text-ds-ink shadow-sm transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-55 ${extra}`
}

export function connectPhoneTargetIcon(provider: ClawImProvider, className = 'h-4 w-4'): ReactElement {
  if (provider === 'telegram') {
    return (
      <span className={`inline-flex shrink-0 items-center justify-center rounded-full bg-[#27A7E7] text-white ${className}`}>
        <Send className="h-[65%] w-[65%] -translate-x-[6%]" strokeWidth={2.4} />
      </span>
    )
  }
  return <ClawProviderLogo provider={provider} className={className} />
}

export function connectPhoneTopTargetLabel(
  t: (key: string, values?: Record<string, unknown>) => string,
  target: ClawInstallTarget
): string {
  if (target === 'telegram') return 'TELE'
  return clawInstallTargetLabel(t, target)
}

export function formatConnectPhoneUserCode(userCode: string, deviceCode: string): string {
  const source = userCode.trim() || deviceCode
  const compact = source.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8)
  if (compact.length <= 4) return compact
  return `${compact.slice(0, 4)}-${compact.slice(4)}`
}

type TranslateFn = (key: string, values?: Record<string, unknown>) => string

export function useConnectPhoneQrInstall({
  channels,
  initialTarget = 'feishu',
  preserveRoute = false,
  t,
  onAddProvider,
  onTargetChange
}: {
  channels: ClawImChannelV1[]
  initialTarget?: ClawInstallTarget
  preserveRoute?: boolean
  t: TranslateFn
  onAddProvider: AddClawPhoneChannel
  onTargetChange?: () => void
}) {
  const [target, setTarget] = useState<ClawInstallTarget>(initialTarget)
  const [installQr, setInstallQr] = useState<ClawInstallQrState>(INITIAL_QR_STATE)
  const [saving, setSaving] = useState(false)
  const installPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const installCountdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const installRequestInFlightRef = useRef(false)
  const installAttemptRef = useRef(0)
  const targetProvider = connectPhoneProviderForTarget(target)
  const hasExistingChannel = hasClawPhoneChannel(channels, targetProvider)
  const displayUserCode = targetProvider === 'weixin'
    ? ''
    : formatConnectPhoneUserCode(installQr.userCode, installQr.deviceCode)
  const installQrIsImage = installQr.url.startsWith('data:image/')

  const clearInstallTimers = useCallback((): void => {
    if (installPollTimerRef.current) {
      clearInterval(installPollTimerRef.current)
      installPollTimerRef.current = null
    }
    if (installCountdownTimerRef.current) {
      clearInterval(installCountdownTimerRef.current)
      installCountdownTimerRef.current = null
    }
  }, [])

  const cancelInstallAttempt = useCallback((): void => {
    installAttemptRef.current += 1
    installRequestInFlightRef.current = false
    clearInstallTimers()
  }, [clearInstallTimers])

  useEffect(() => cancelInstallAttempt, [cancelInstallAttempt])

  useEffect(() => {
    cancelInstallAttempt()
    setSaving(false)
    setInstallQr(INITIAL_QR_STATE)
    onTargetChange?.()
  }, [cancelInstallAttempt, onTargetChange, target])

  useEffect(() => {
    if (!hasExistingChannel) return
    cancelInstallAttempt()
    setSaving(false)
    setInstallQr(INITIAL_QR_STATE)
  }, [cancelInstallAttempt, hasExistingChannel])

  const addConnectedChannel = async (
    poll: Extract<ClawImInstallPollResult, { done: true }>
  ): Promise<void> => {
    const provider = poll.kind
    if (hasClawPhoneChannel(channels, provider)) {
      setInstallQr({
        ...INITIAL_QR_STATE,
        status: 'error',
        error: t('connectPhoneProviderAlreadyConnected', {
          provider: provider === 'weixin' ? clawInstallTargetLabel(t, 'weixin') : 'Feishu / Lark'
        })
      })
      return
    }
    setSaving(true)
    try {
      const baseOptions = createConnectPhoneChannelOptions(provider)
      await onAddProvider(
        provider,
        createConnectPhoneAgentProfile(),
        createConnectPhoneCredential(poll),
        preserveRoute ? { ...baseOptions, preserveRoute: true } : baseOptions
      )
    } catch (error) {
      setInstallQr((current) => ({
        ...current,
        status: 'error',
        error: formatClawInstallError(error instanceof Error ? error.message : String(error), t)
      }))
    } finally {
      setSaving(false)
    }
  }

  const startOfficialInstallQr = async (): Promise<void> => {
    if (target === 'telegram') return
    if (hasExistingChannel) {
      setInstallQr({
        ...INITIAL_QR_STATE,
        status: 'error',
        error: t('connectPhoneProviderAlreadyConnected', {
          provider: targetProvider === 'weixin' ? clawInstallTargetLabel(t, 'weixin') : 'Feishu / Lark'
        })
      })
      return
    }
    if (
      saving ||
      installRequestInFlightRef.current ||
      installQr.status === 'loading' ||
      installQr.status === 'showing'
    ) {
      return
    }
    if (
      typeof window === 'undefined' ||
      typeof window.kunGui?.startClawImInstallQr !== 'function'
    ) {
      setInstallQr({
        ...INITIAL_QR_STATE,
        status: 'error',
        error: t('clawAddImOfficialQrUnavailable')
      })
      return
    }

    clearInstallTimers()
    const installAttempt = installAttemptRef.current + 1
    installAttemptRef.current = installAttempt
    installRequestInFlightRef.current = true
    setSaving(false)
    setInstallQr({ ...INITIAL_QR_STATE, status: 'loading' })
    const request = connectPhoneInstallRequestOptions(target)
    let result: ClawImInstallQrResult
    try {
      result = await window.kunGui.startClawImInstallQr(request.provider, request.options)
    } catch (error) {
      if (installAttempt !== installAttemptRef.current) return
      setInstallQr({
        ...INITIAL_QR_STATE,
        status: 'error',
        error: formatClawInstallError(error instanceof Error ? error.message : String(error), t)
      })
      return
    } finally {
      if (installAttempt === installAttemptRef.current) {
        installRequestInFlightRef.current = false
      }
    }
    if (installAttempt !== installAttemptRef.current) return
    if (!result.ok) {
      setInstallQr({
        ...INITIAL_QR_STATE,
        status: 'error',
        error: formatClawInstallError(result.message, t)
      })
      return
    }

    setInstallQr({
      status: 'showing',
      url: result.url,
      deviceCode: result.deviceCode,
      userCode: result.userCode,
      timeLeft: result.expireIn,
      error: ''
    })
    installCountdownTimerRef.current = setInterval(() => {
      setInstallQr((current) => {
        if (current.status !== 'showing') return current
        if (current.timeLeft <= 1) {
          installAttemptRef.current += 1
          clearInstallTimers()
          return {
            ...current,
            status: 'error',
            timeLeft: 0,
            error: t('clawAddImOfficialQrExpired')
          }
        }
        return { ...current, timeLeft: current.timeLeft - 1 }
      })
    }, 1000)
    const waitForInstall = async (): Promise<void> => {
      try {
        if (
          typeof window === 'undefined' ||
          typeof window.kunGui?.pollClawImInstall !== 'function'
        ) {
          throw new Error(t('clawAddImOfficialQrUnavailable'))
        }
        const poll = await window.kunGui.pollClawImInstall(request.provider, result.deviceCode)
        if (installAttempt !== installAttemptRef.current) return
        if (poll.done) {
          clearInstallTimers()
          setInstallQr((current) => ({
            ...current,
            status: 'success',
            error: '',
            timeLeft: 0
          }))
          await addConnectedChannel(poll)
          return
        }
        if (poll.error) {
          installAttemptRef.current += 1
          clearInstallTimers()
          setInstallQr((current) => ({
            ...current,
            status: 'error',
            error: formatClawInstallError(poll.error ?? t('clawAddImOfficialQrFailed'), t)
          }))
        }
      } catch (error) {
        if (installAttempt !== installAttemptRef.current) return
        installAttemptRef.current += 1
        clearInstallTimers()
        setInstallQr((current) => ({
          ...current,
          status: 'error',
          error: formatClawInstallError(error instanceof Error ? error.message : String(error), t)
        }))
      }
    }
    if (request.provider === 'weixin') {
      void waitForInstall()
    } else {
      installPollTimerRef.current = setInterval(() => {
        void waitForInstall()
      }, Math.max(result.interval, 3) * 1000)
    }
  }

  return {
    target,
    setTarget,
    installQr,
    saving,
    targetProvider,
    hasExistingChannel,
    displayUserCode,
    installQrIsImage,
    startOfficialInstallQr
  }
}

export function ConnectPhoneQrGraphic({
  installQr,
  installQrIsImage,
  qrSize,
  spinnerClassName,
  t
}: {
  installQr: ClawInstallQrState
  installQrIsImage: boolean
  qrSize: number
  spinnerClassName: string
  t: TranslateFn
}): ReactElement | null {
  return (
    <>
      {installQr.status === 'loading' ? (
        <div role="status" className="grid justify-items-center gap-2 text-ds-muted">
          <Loader2 className={spinnerClassName} strokeWidth={2} />
          <span className="text-[12px]">{t('connectPhoneQrLoading')}</span>
        </div>
      ) : null}

      {installQr.url && installQr.status !== 'loading' ? (
        installQrIsImage ? (
          <img
            src={installQr.url}
            alt={t('connectPhoneGenerateQr')}
            style={{ width: qrSize, height: qrSize }}
            className="object-contain"
          />
        ) : (
          <QRCodeSVG value={installQr.url} size={qrSize} marginSize={1} />
        )
      ) : null}
    </>
  )
}

export function ConnectPhoneQrStatusFeedback({
  installQr,
  saving,
  hasExistingChannel,
  onRetry,
  t
}: {
  installQr: ClawInstallQrState
  saving: boolean
  hasExistingChannel: boolean
  onRetry: () => void
  t: TranslateFn
}): ReactElement {
  return (
    <>
      {installQr.status === 'showing' ? (
        <div className="mt-3 text-center text-[12px] tabular-nums text-ds-muted">
          {t('clawAddImOfficialQrTimeLeft', { seconds: installQr.timeLeft })}
        </div>
      ) : null}

      {installQr.status === 'success' ? (
        <div role="status" className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-3 py-1.5 text-[12px] font-semibold text-emerald-600 dark:text-emerald-300">
          <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.9} />
          {saving ? t('connectPhoneBinding') : t('clawAddImOfficialQrSuccess')}
        </div>
      ) : null}

      {installQr.status === 'error' ? (
        <div className="mt-3 grid justify-items-center gap-2">
          <div role="alert" className="max-w-[220px] text-center text-[13px] leading-5 [overflow-wrap:anywhere] text-red-600 dark:text-red-300">
            {installQr.error || t('clawAddImOfficialQrFailed')}
          </div>
          {!hasExistingChannel ? (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.8} />
              {t('clawAddImOfficialQrRetry')}
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
