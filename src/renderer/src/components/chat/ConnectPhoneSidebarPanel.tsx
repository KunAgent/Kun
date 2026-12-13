import type { ReactElement } from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CheckCircle2,
  Loader2,
  LogOut,
  QrCode
} from 'lucide-react'
import {
  KubaiMessageCircle as MessageSquare,
  KubaiPlus as Plus,
  KubaiSettings as Settings
} from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import type { ClawImChannelV1 } from '@shared/app-settings'
import { confirmDialog } from '../../lib/confirm-dialog'
import {
  type ClawInstallTarget,
  clawInstallTargetLabel
} from './SidebarClawDialogHelpers'
import { ClawProviderLogo } from './SidebarClaw'
import { ListExitRow } from '../sidebar/ListExitRow'
import { useListExitMotion } from '../sidebar/use-list-exit-motion'
import {
  CONNECT_PHONE_TARGETS,
  ConnectPhoneQrGraphic,
  ConnectPhoneQrStatusFeedback,
  connectPhoneProviderForTarget,
  connectPhoneTargetIcon,
  connectPhoneTopTargetLabel,
  hasClawPhoneChannel,
  surfaceButtonClass,
  useConnectPhoneQrInstall,
  type AddClawPhoneChannel
} from './connect-phone-support'

export function ConnectPhoneSidebarPanel({
  channels,
  initialTarget = 'feishu',
  onAddProvider,
  onDisconnect,
  onOpenSettings
}: {
  channels: ClawImChannelV1[]
  initialTarget?: ClawInstallTarget
  onAddProvider: AddClawPhoneChannel
  onDisconnect: (channelId: string) => Promise<void>
  onOpenSettings: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const [disconnecting, setDisconnecting] = useState(false)
  const [disconnectError, setDisconnectError] = useState('')
  const [bottomPanelOpen, setBottomPanelOpen] = useState(false)
  const clearDisconnectError = useCallback(() => setDisconnectError(''), [])
  const {
    target,
    setTarget,
    installQr,
    saving,
    targetProvider,
    hasExistingChannel,
    displayUserCode,
    installQrIsImage,
    startOfficialInstallQr
  } = useConnectPhoneQrInstall({
    channels,
    initialTarget,
    preserveRoute: true,
    t,
    onAddProvider,
    onTargetChange: clearDisconnectError
  })
  const connectedChannel = channels.find((channel) => channel.provider === targetProvider) ?? null
  const sortedChannels = useMemo(
    () => [...channels].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    [channels]
  )
  const channelExits = useListExitMotion<ClawImChannelV1>((channel) => channel.id)
  const renderedChannels = channelExits.merge('connect-phone-channels', sortedChannels)
  const firstAvailableTarget = CONNECT_PHONE_TARGETS.find(
    (item) => !hasClawPhoneChannel(channels, connectPhoneProviderForTarget(item))
  ) ?? null

  useEffect(() => {
    setTarget(initialTarget)
  }, [initialTarget, setTarget])

  const disconnectChannel = async (): Promise<void> => {
    if (!connectedChannel || disconnecting) return
    const confirmed = await confirmDialog(
      t('connectPhoneDisconnectConfirm', { name: connectedChannel.label })
    )
    if (!confirmed) return

    setDisconnectError('')
    setDisconnecting(true)
    channelExits.hold(connectedChannel.id)
    try {
      await onDisconnect(connectedChannel.id)
      channelExits.commit(connectedChannel.id)
      setBottomPanelOpen(false)
    } catch (error) {
      channelExits.cancel(connectedChannel.id)
      setDisconnectError(error instanceof Error ? error.message : String(error))
    } finally {
      setDisconnecting(false)
    }
  }

  return (
    <div className="ds-no-drag flex min-h-0 flex-1 flex-col gap-3 px-2 pt-2">
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="text-[12px] font-medium uppercase tracking-[0.08em] text-[#9aa5b5] dark:text-white/35">
            {t('clawSidebarIm')}
          </span>
          <span className="flex items-center gap-1">
            <button
              type="button"
              disabled={!firstAvailableTarget}
              onClick={() => {
                setBottomPanelOpen(true)
                if (firstAvailableTarget) setTarget(firstAvailableTarget)
              }}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-40"
              aria-label={t('clawAddIm')}
              aria-expanded={bottomPanelOpen}
              aria-controls="connect-phone-add-panel"
              title={t('clawAddIm')}
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.9} />
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
              aria-label={t('clawSettings')}
              title={t('clawSettings')}
            >
              <Settings className="h-3.5 w-3.5" strokeWidth={1.9} />
            </button>
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-0.5 pb-2">
          {renderedChannels.length === 0 ? (
            <div className="mx-1 rounded-[14px] border border-dashed border-ds-border-muted bg-ds-main/35 px-3 py-4">
              <p className="text-[13.5px] font-medium text-ds-muted">{t('clawNoImTitle')}</p>
              <p className="mt-1 text-[12px] leading-5 text-ds-faint">
                {t('clawNoImSub')}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              {renderedChannels.map(({ item: channel, exiting }) => {
                const providerTarget: ClawInstallTarget =
                  channel.provider === 'telegram' ? 'telegram'
                    : channel.provider === 'weixin' ? 'weixin' : 'feishu'
                const active = !exiting && channel.provider === targetProvider
                const disabled = !channel.enabled
                const sortedConversations = [...channel.conversations].sort(
                  (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
                )
                const latestConversation = sortedConversations[0] ?? null
                const providerLabel = channel.provider === 'telegram' ? 'Telegram'
                  : channel.provider === 'weixin' ? 'WeChat' : 'Feishu / Lark'
                const secondaryLabel = latestConversation?.senderName.trim()
                  || latestConversation?.chatId.trim()
                  || `${providerLabel} · ${channel.model}`
                return (
                  <ListExitRow key={channel.id} exiting={exiting} gap={4}>
                    <button
                      type="button"
                      disabled={exiting}
                      onClick={() => {
                        setBottomPanelOpen(true)
                        setTarget(providerTarget)
                      }}
                      className={`group flex min-h-[64px] w-full items-center gap-2 rounded-[12px] border px-2.5 py-2 text-left transition ${
                        active
                          ? 'border-accent/20 bg-accent/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.62)]'
                          : 'border-transparent hover:border-ds-border hover:bg-ds-hover/70'
                      } ${disabled ? 'opacity-55' : ''}`}
                      title={disabled ? t('clawImDisabledSidebar') : channel.label}
                    >
                      <MessageSquare className="h-4 w-4 shrink-0 text-ds-faint" strokeWidth={1.75} />
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-ds-card/75">
                        <ClawProviderLogo provider={channel.provider} className="h-5 w-5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium text-ds-ink">
                          {channel.label}
                        </span>
                        <span className="mt-0.5 block truncate text-[12px] text-ds-faint">
                          {secondaryLabel}
                        </span>
                      </span>
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          disabled ? 'bg-ds-faint' : 'bg-emerald-400'
                        }`}
                      />
                    </button>
                  </ListExitRow>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {bottomPanelOpen ? (
        <div
          id="connect-phone-add-panel"
          className="mx-1 shrink-0 border-t border-ds-border-muted/70 pt-3"
        >
        <div className="mb-3 flex items-center gap-2 px-1 text-[12px] font-semibold text-[#9aa5b5] dark:text-white/40">
          <ClawProviderLogo provider={targetProvider} className="h-4 w-4" />
          <span>{t('claw')}</span>
        </div>

        <div className="grid grid-cols-4 gap-1 rounded-[14px] border border-ds-border bg-ds-card p-1 shadow-sm">
          {CONNECT_PHONE_TARGETS.map((item) => {
            const active = target === item
            const provider = connectPhoneProviderForTarget(item)
            return (
              <button
                key={item}
                type="button"
                onClick={() => setTarget(item)}
                className={`inline-flex min-h-[32px] min-w-0 items-center justify-center gap-1.5 rounded-[10px] px-2 text-[10.5px] font-semibold whitespace-nowrap transition ${
                  active
                    ? 'bg-accent/10 text-accent'
                    : 'text-ds-faint hover:bg-ds-hover hover:text-ds-ink'
                }`}
                aria-pressed={active}
              >
                {connectPhoneTargetIcon(provider, 'h-3.5 w-3.5')}
                {connectPhoneTopTargetLabel(t, item)}
              </button>
            )
          })}
        </div>

        {connectedChannel ? (
          <div className="mt-3 rounded-[14px] border border-ds-border bg-ds-card px-3 py-3 shadow-sm">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-emerald-500/12 text-emerald-600 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4" strokeWidth={1.9} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-semibold text-ds-ink">
                  {connectedChannel.label}
                </span>
                <span className="mt-1 block truncate text-[12px] text-ds-faint">
                  {connectedChannel.enabled
                    ? t('clawManageImConnected')
                    : t('clawImDisabledSidebar')}
                </span>
              </span>
            </div>
            <div className="mt-3 grid gap-2">
              {!connectedChannel.enabled ? (
                <div className="rounded-[8px] bg-amber-500/10 px-2.5 py-2 text-[12px] leading-5 text-amber-800 dark:text-amber-200">
                  {t('connectPhoneDisabledConnectionHint')}
                </div>
              ) : null}
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex min-h-[30px] w-full items-center justify-center gap-1.5 rounded-[8px] border border-ds-border bg-ds-main/55 px-2.5 py-1.5 text-[12.5px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
              >
                <Settings className="h-3.5 w-3.5" strokeWidth={1.8} />
                {t('clawSettings')}
              </button>
              <button
                type="button"
                onClick={() => void disconnectChannel()}
                disabled={disconnecting}
                className="inline-flex min-h-[30px] w-full items-center justify-center gap-1.5 rounded-[8px] border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[12.5px] font-medium text-rose-700 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-200 dark:hover:bg-rose-500/15"
              >
                {disconnecting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
                ) : (
                  <LogOut className="h-3.5 w-3.5" strokeWidth={1.8} />
                )}
                {disconnecting ? t('connectPhoneDisconnecting') : t('connectPhoneDisconnect')}
              </button>
            </div>
            {disconnectError ? (
              <div className="mt-2 rounded-[8px] bg-red-500/10 px-2.5 py-2 text-[12px] leading-relaxed text-red-600 dark:text-red-300">
                {disconnectError}
              </div>
            ) : null}
          </div>
        ) : (
          target === 'telegram' ? (
            <div className="mt-3 flex flex-col items-center rounded-[14px] border border-ds-border bg-ds-card px-3 py-4 shadow-sm">
              <span className="flex h-12 w-12 items-center justify-center rounded-[14px] bg-[#26A5E4]/10">
                <ClawProviderLogo provider="telegram" className="h-6 w-6" />
              </span>
              <div className="mt-3 text-center text-[12.5px] font-semibold text-ds-ink">
                {t('connectPhoneTelegramSetupTitle')}
              </div>
              <p className="mt-1.5 max-w-[240px] text-center text-[11.5px] leading-5 text-ds-faint">
                {t('connectPhoneTelegramSetupHint')}
              </p>
              <button
                type="button"
                onClick={onOpenSettings}
                className={surfaceButtonClass('mt-3 min-h-[30px] w-full rounded-[8px] px-2.5 py-1.5 text-[12px]')}
              >
                <Settings className="h-3.5 w-3.5" strokeWidth={1.8} />
                {t('connectPhoneTelegramGoSettings')}
              </button>
            </div>
          ) : (
            <div className="mt-3 flex flex-col items-center rounded-[14px] border border-ds-border bg-ds-card px-3 py-4 shadow-sm">
              <div className="flex h-[156px] w-full items-center justify-center rounded-[10px] border border-[#ececea] bg-white p-2">
                {installQr.status === 'idle' ? (
                  <div className="grid justify-items-center gap-3">
                    <div className="flex h-14 w-14 items-center justify-center rounded-[14px] bg-[#f3f4f2] text-[#9aa2ad]">
                      <QrCode className="h-7 w-7" strokeWidth={1.7} />
                    </div>
                    <button
                      type="button"
                      onClick={() => void startOfficialInstallQr()}
                      className={surfaceButtonClass('min-h-[32px] rounded-[8px] px-3 py-1.5 text-[12px]')}
                    >
                      {t('connectPhoneGenerateQr')}
                    </button>
                  </div>
                ) : null}

                <ConnectPhoneQrGraphic
                  installQr={installQr}
                  installQrIsImage={installQrIsImage}
                  qrSize={136}
                  spinnerClassName="h-5 w-5 motion-safe:animate-spin"
                  t={t}
                />
              </div>

              <ConnectPhoneQrStatusFeedback
                installQr={installQr}
                saving={saving}
                hasExistingChannel={hasExistingChannel}
                onRetry={() => void startOfficialInstallQr()}
                t={t}
              />

              <div className="mt-4 text-center text-[12px] leading-5 text-[#8d95a1]">
                <div className="inline-flex items-center justify-center gap-1.5 font-medium text-[#68707c] dark:text-white/55">
                  <ClawProviderLogo provider={targetProvider} className="h-4 w-4" />
                  {clawInstallTargetLabel(t, target)}
                </div>
                <div className="mt-1">{t('connectPhoneAutoBindHint')}</div>
                {displayUserCode ? (
                  <div className="mt-2 font-mono text-[13px] tracking-normal text-ds-ink">
                    {t('connectPhoneUserCode', { code: displayUserCode })}
                  </div>
                ) : null}
              </div>
            </div>
          )
        )}
        </div>
      ) : null}
    </div>
  )
}
