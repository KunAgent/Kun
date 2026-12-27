import type { ReactElement } from 'react'
import { useMemo } from 'react'
import { ClawProviderLogo } from '../icons/ClawProviderLogo'
import {
  KubaiMessageCircle as MessageSquare,
  KubaiPlus as Plus,
  KubaiRefresh as RefreshCw,
  KubaiSettings as Settings
} from '../icons/kubai-main-icons'
import type { ClawImChannelV1 } from '@shared/app-settings'
import {
  SidebarIconButton,
  SidebarSectionHeader,
  SidebarTreeRow
} from '../sidebar/SidebarPrimitives'
import { ListExitRow } from '../sidebar/ListExitRow'
import type { ListExitController } from '../sidebar/use-list-exit-motion'

export { ClawProviderLogo }

type ClawSidebarContentProps = {
  channels: ClawImChannelV1[]
  activeChannelId: string
  activeThreadId: string | null
  runtimeReady: boolean
  channelExits?: ListExitController<ClawImChannelV1>
  onSelectChannel: (channelId: string) => void
  onAddChannel: () => void
  onResetChannel: (channelId: string) => void
  onOpenSettings: () => void
  t: (k: string, opts?: Record<string, unknown>) => string
}

export function ClawSidebarContent({
  channels,
  activeChannelId,
  activeThreadId,
  runtimeReady,
  channelExits,
  onSelectChannel,
  onAddChannel,
  onResetChannel,
  onOpenSettings,
  t
}: ClawSidebarContentProps): ReactElement {
  const sortedChannels = useMemo(
    () => [...channels].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    [channels]
  )
  const renderedChannels = channelExits
    ? channelExits.merge('claw-sidebar', sortedChannels)
    : sortedChannels.map((item) => ({ item, exiting: false }))

  return (
    <div className="ds-no-drag flex min-h-0 flex-1 flex-col">
      <SidebarSectionHeader
        label={t('clawSidebarIm')}
        actions={
          <>
            <SidebarIconButton
              onClick={onAddChannel}
              title={t('clawAddIm')}
              ariaLabel={t('clawAddIm')}
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
            </SidebarIconButton>
            <SidebarIconButton
              onClick={onOpenSettings}
              disabled={channels.length === 0}
              title={t('clawSettings')}
              ariaLabel={t('clawSettings')}
            >
              <Settings className="h-3.5 w-3.5" strokeWidth={1.75} />
            </SidebarIconButton>
          </>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto px-0.5 pb-1">
        {renderedChannels.length === 0 ? (
          <div className="mx-2 mt-2 rounded-2xl border border-dashed border-ds-border-muted bg-ds-main/35 px-3 py-4">
            <p className="text-[14px] font-medium text-ds-muted">{t('clawNoImTitle')}</p>
            <p className="mt-1 text-[13px] leading-5 text-ds-faint">
              {t('clawNoImSub')}
            </p>
            <button
              type="button"
              onClick={onAddChannel}
              className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[12.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
            >
              <Plus className="h-3.5 w-3.5 text-accent" strokeWidth={1.9} />
              {t('clawAddIm')}
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-1 pt-1">
            {renderedChannels.map(({ item: channel, exiting }) => {
              const active = !exiting && channel.id === activeChannelId
              const sortedConversations = [...channel.conversations].sort(
                (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
              )
              const latestConversation = sortedConversations[0] ?? null
              const running = sortedConversations.some(
                (conversation) => conversation.localThreadId.trim() === activeThreadId
              )
              const disabled = !channel.enabled
              const providerLabel = clawProviderDisplayLabel(channel.provider)
              const secondaryLabel = latestConversation?.senderName.trim()
                || latestConversation?.chatId.trim()
                || `${providerLabel} · ${channel.model}`

              return (
                <ListExitRow key={channel.id} exiting={exiting} gap={4}>
                  <SidebarTreeRow
                    active={active}
                    activeVariant="outline"
                    className={disabled ? 'opacity-55' : undefined}
                    title={disabled ? t('clawImDisabledSidebar') : channel.label}
                    disabled={!runtimeReady || disabled || exiting}
                    onClick={() => onSelectChannel(channel.id)}
                    trailing={
                      <span
                        className={`mx-1 h-2 w-2 shrink-0 rounded-full ${
                        disabled
                          ? 'bg-ds-faint'
                          : running || channel.threadId.trim()
                            ? 'bg-emerald-400'
                            : 'bg-amber-400'
                      }`}
                      />
                    }
                    actions={
                      <SidebarIconButton
                        onClick={() => onResetChannel(channel.id)}
                        disabled={!runtimeReady || disabled || exiting}
                        title={t('clawClearSession')}
                        ariaLabel={t('clawClearSession')}
                        stopPropagation
                      >
                        <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.9} />
                      </SidebarIconButton>
                    }
                  >
                    <MessageSquare className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.8} />
                    <ClawProviderPill provider={channel.provider} active={active} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{channel.label}</span>
                      <span className="mt-0.5 block truncate text-[11.5px] text-ds-faint">
                        {secondaryLabel}
                      </span>
                    </span>
                  </SidebarTreeRow>
                </ListExitRow>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

export function clawProviderDisplayLabel(provider: ClawImChannelV1['provider']): string {
  if (provider === 'weixin') return 'WeChat'
  if (provider === 'telegram') return 'Telegram'
  return 'Feishu / Lark'
}

export function ClawProviderPill({
  provider,
  active
}: {
  provider: ClawImChannelV1['provider']
  active: boolean
}): ReactElement {
  return (
    <span
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] text-[11px] font-semibold ${
        active
          ? 'bg-accent/15 text-accent'
          : 'bg-ds-subtle text-ds-muted'
      }`}
    >
      <ClawProviderLogo provider={provider} className="h-[18px] w-[18px]" />
    </span>
  )
}
