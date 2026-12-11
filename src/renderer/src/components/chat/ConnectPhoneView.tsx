import type { ReactElement } from 'react'
import {
  AtSign,
  Battery,
  ChevronLeft,
  Image as ImageIcon,
  Maximize2,
  MoreHorizontal,
  PlusCircle,
  QrCode,
  Smile,
  Wifi
} from 'lucide-react'
import {
  KubaiMic as Mic
} from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import { clawInstallTargetLabel } from './SidebarClawDialogHelpers'
import { ClawProviderLogo } from './SidebarClaw'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'

export { ConnectPhoneSidebarPanel } from './ConnectPhoneSidebarPanel'
export {
  connectPhoneInstallRequestOptions,
  connectPhoneProviderForTarget,
  createConnectPhoneAgentProfile,
  createConnectPhoneChannelOptions,
  createConnectPhoneCredential,
  createTelegramCredential,
  formatConnectPhoneUserCode,
  hasClawPhoneChannel,
  hasEnabledClawPhoneChannel
} from './connect-phone-support'
import {
  CONNECT_PHONE_TARGETS,
  ConnectPhoneQrGraphic,
  ConnectPhoneQrStatusFeedback,
  connectPhoneProviderForTarget,
  connectPhoneTargetIcon,
  connectPhoneTopTargetLabel,
  hasEnabledClawPhoneChannel,
  surfaceButtonClass,
  useConnectPhoneQrInstall,
  type Props
} from './connect-phone-support'

export function ConnectPhoneView({
  channels,
  onAddProvider,
  leftSidebarCollapsed,
  onToggleSidebar
}: Props): ReactElement {
  const { t } = useTranslation('common')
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
    t,
    onAddProvider
  })

  const hasDisabledChannels = hasExistingChannel && !hasEnabledClawPhoneChannel(channels, targetProvider)

  return (
    <section className="ds-no-drag relative flex min-h-0 flex-1 overflow-hidden bg-transparent">
      {leftSidebarCollapsed ? (
        <div className="ds-window-controls-collapsed-titlebar-anchor absolute top-4 z-20">
          <SidebarTitlebarToggleButton
            onClick={onToggleSidebar}
            title={t('sidebarExpand')}
            ariaLabel={t('sidebarExpand')}
          />
        </div>
      ) : null}

      <div className="grid min-h-0 w-full grid-cols-1 gap-8 px-5 py-4 lg:grid-cols-[minmax(520px,1fr)_minmax(430px,0.76fr)] lg:px-4">
        <div className="flex min-h-0 items-center justify-center pb-4 pt-2">
          <div className="w-full max-w-[640px] text-left">
            <h1 className="text-[28px] font-semibold tracking-normal text-ds-ink">
              {t('connectPhoneTitle')}
            </h1>
            <p className="mt-2 max-w-[520px] text-[14px] leading-6 text-ds-muted">
              {t('connectPhoneSubtitle')}
            </p>

            <div className="mt-8 text-[12.5px] font-medium text-ds-faint">{t('connectPhoneStepChoose')}</div>
            <div role="radiogroup" aria-label={t('connectPhoneStepChoose')} className="mt-2.5 grid w-full grid-cols-4 gap-2.5">
              {CONNECT_PHONE_TARGETS.map((item) => {
                const active = target === item
                const provider = connectPhoneProviderForTarget(item)
                return (
                  <button
                    key={item}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setTarget(item)}
                    className={`flex h-16 min-w-0 items-center gap-2.5 rounded-[16px] bg-ds-card px-3.5 text-left text-[13.5px] font-semibold text-ds-ink transition-shadow duration-150 ${
                      active
                        ? 'shadow-[0_0_0_2px_var(--ds-accent),var(--kun-shadow-rest)]'
                        : 'shadow-[var(--kun-shadow-hair)] hover:shadow-[var(--kun-shadow-rest)]'
                    }`}
                  >
                    {connectPhoneTargetIcon(provider, 'h-5 w-5 shrink-0')}
                    <span className="min-w-0 flex-1 truncate">{connectPhoneTopTargetLabel(t, item)}</span>
                    <span
                      aria-hidden="true"
                      className={`h-[18px] w-[18px] shrink-0 rounded-full ${active ? 'shadow-[inset_0_0_0_5px_var(--ds-accent)]' : 'shadow-[inset_0_0_0_1.5px_var(--kun-hair-3)]'}`}
                    />
                  </button>
                )
              })}
            </div>

            <div className="mt-8 text-[12.5px] font-medium text-ds-faint">{t('connectPhoneStepScan')}</div>

            {target === 'telegram' ? (
              <div className="mt-2.5 flex w-full max-w-[400px] flex-col items-center rounded-[22px] border-0 bg-ds-card p-6 shadow-[var(--kun-shadow-rest)]">
                <span className="flex h-14 w-14 items-center justify-center rounded-[18px] bg-[#26A5E4]/10">
                  <ClawProviderLogo provider="telegram" className="h-8 w-8" />
                </span>
                <div className="mt-4 text-center text-[15px] font-semibold text-ds-ink">
                  {t('connectPhoneTelegramSetupTitle')}
                </div>
                <p className="mt-2 max-w-[320px] text-center text-[13px] leading-6 text-ds-faint">
                  {t('connectPhoneTelegramSetupHint')}
                </p>
                <ol className="mt-3 grid max-w-[320px] gap-1.5 text-left text-[12.5px] leading-5 text-ds-muted">
                  <li className="flex gap-2">
                    <span className="shrink-0 font-semibold text-ds-faint">1.</span>
                    <span>{t('connectPhoneTelegramStep1')}</span>
                  </li>
                  <li className="flex gap-2">
                    <span className="shrink-0 font-semibold text-ds-faint">2.</span>
                    <span>{t('connectPhoneTelegramStep2')}</span>
                  </li>
                  <li className="flex gap-2">
                    <span className="shrink-0 font-semibold text-ds-faint">3.</span>
                    <span>{t('connectPhoneTelegramStep3')}</span>
                  </li>
                </ol>
              </div>
            ) : (
              <>
                <div className="mt-2.5 flex h-[226px] w-[226px] flex-col items-center justify-center rounded-[22px] border-0 bg-ds-card p-3 shadow-[var(--kun-shadow-rest)]">
                  {installQr.status === 'idle' ? (
                    <div className="grid justify-items-center gap-4">
                      <div className="flex h-20 w-20 items-center justify-center rounded-[18px] bg-[#f3f4f2] text-[#9aa2ad]">
                        <QrCode className="h-9 w-9" strokeWidth={1.7} />
                      </div>
                      <button
                        type="button"
                        onClick={() => void startOfficialInstallQr()}
                        disabled={hasExistingChannel}
                        className={surfaceButtonClass('min-h-[36px] px-3.5')}
                      >
                        {t('connectPhoneGenerateQr')}
                      </button>
                    </div>
                  ) : null}

                  <ConnectPhoneQrGraphic
                    installQr={installQr}
                    installQrIsImage={installQrIsImage}
                    qrSize={204}
                    spinnerClassName="h-6 w-6 motion-safe:animate-spin"
                    t={t}
                  />

                  <ConnectPhoneQrStatusFeedback
                    installQr={installQr}
                    saving={saving}
                    hasExistingChannel={hasExistingChannel}
                    onRetry={() => void startOfficialInstallQr()}
                    t={t}
                  />
                </div>

                <div className="mt-4 text-center text-[12.5px] leading-5 text-[#a1a7af]">
                  <div className="inline-flex items-center justify-center gap-1.5 font-medium text-[#68707c] dark:text-white/55">
                    <ClawProviderLogo provider={targetProvider} className="h-4 w-4" />
                    {t(targetProvider === 'weixin' ? 'connectPhoneScanHintWeixin' : 'connectPhoneScanHint')}
                  </div>
                  <div className="mt-1">{t('connectPhoneAutoBindHint')}</div>
                  {displayUserCode ? (
                    <div className="mt-3 font-mono text-[13px] tracking-normal text-ds-ink">
                      {t('connectPhoneUserCode', { code: displayUserCode })}
                    </div>
                  ) : null}
                  {hasDisabledChannels ? (
                    <div className="mt-1">{t('connectPhoneDisabledConnectionHint')}</div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>

        <div className="hidden min-h-0 items-stretch justify-center lg:flex">
          <div className="flex h-full max-h-[860px] w-full items-center justify-center rounded-[24px] border border-white/70 bg-[#98cef0] px-8 py-7 shadow-[inset_0_1px_0_rgba(255,255,255,0.55),0_22px_48px_rgba(71,117,151,0.12)]">
            <div className="relative aspect-[0.54] h-[min(80vh,720px)] min-h-[560px] rounded-[48px] border-[7px] border-[#151718] bg-[#151718] shadow-[0_26px_52px_rgba(26,38,50,0.22)]">
              <div className="absolute -left-[11px] top-[156px] h-10 w-[5px] rounded-l-full bg-[#25282c]" />
              <div className="absolute -left-[11px] top-[216px] h-12 w-[5px] rounded-l-full bg-[#25282c]" />
              <div className="absolute -right-[11px] top-[210px] h-20 w-[5px] rounded-r-full bg-[#25282c]" />
              <div className="absolute left-1/2 top-[13px] z-20 h-[30px] w-[92px] -translate-x-1/2 rounded-full bg-black" />
              <div className="absolute right-[74px] top-[20px] z-30 h-3 w-3 rounded-full bg-[#151a1f]" />
              <div className="flex h-full flex-col overflow-hidden rounded-[40px] bg-[#fffefa]">
                <div className="flex h-[54px] shrink-0 items-end justify-between px-6 pb-2 text-[#111827]">
                  <span className="text-[13px] font-semibold">9:41</span>
                  <span className="flex items-center gap-1.5">
                    <Wifi className="h-4 w-4" strokeWidth={2} />
                    <Battery className="h-4 w-4" strokeWidth={2} />
                  </span>
                </div>
                <div className="relative flex h-12 shrink-0 items-center justify-between border-b border-[#f0f1ef] px-4 text-[#111827]">
                  <ChevronLeft className="h-6 w-6" strokeWidth={1.8} />
                  <div className="absolute left-1/2 flex -translate-x-1/2 items-center gap-1.5 text-[14px] font-semibold">
                    <span>kun</span>
                    <span className="rounded-[4px] bg-[#eee7ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#8b5cf6]">AI</span>
                  </div>
                  <MoreHorizontal className="h-5 w-5" strokeWidth={2} />
                </div>
                <div className="min-h-0 flex-1 bg-[#fffefa] px-5 pt-6">
                  <div className="ml-auto flex max-w-[248px] items-start gap-2">
                    <div className="rounded-[8px] bg-[#d6ebfb] px-4 py-3 text-left text-[13px] font-medium leading-5 text-[#1f2937]">
                      {t('connectPhonePreviewUser')}
                    </div>
                    <div className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#f6d75d] text-[12px] font-bold text-[#695000]">
                      K
                    </div>
                  </div>
                  <div className="mt-5 flex max-w-[274px] items-start gap-2">
                    <span className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#dbeafe] bg-[#f1f7fd] text-[12px] font-bold text-[#2563eb]">
                      K
                    </span>
                    <div className="overflow-hidden rounded-[8px] border border-[#dfe6e9] bg-[#fffefa] text-left shadow-sm">
                      <div className="flex items-center gap-2 bg-[#d2f5db] px-3 py-2">
                        <span className="text-[12px] font-semibold text-[#15803d]">kun</span>
                        <span className="rounded-[4px] bg-[#bff0cf] px-1.5 py-0.5 text-[10px] font-semibold text-[#15803d]">
                          {t('connectPhonePreviewDone')}
                        </span>
                      </div>
                      <div className="px-3 py-3 text-[13px] font-medium leading-5 text-[#3f4147]">
                        {t('connectPhonePreviewAssistant')}
                      </div>
                    </div>
                  </div>
                </div>
                <div className="shrink-0 bg-[#f3f4f2] px-3 pb-3 pt-2">
                  <div className="mb-2 flex h-10 items-center gap-2 rounded-[7px] bg-[#fffefa] px-3 text-[13px] text-[#a3a3a3] shadow-sm">
                    <span className="flex-1">{t('connectPhonePreviewInput')}</span>
                    <Maximize2 className="h-4 w-4 text-[#777]" strokeWidth={1.8} />
                  </div>
                  <div className="flex h-8 items-center justify-between px-1 text-[#70757a]">
                    <Smile className="h-5 w-5" strokeWidth={1.8} />
                    <AtSign className="h-5 w-5" strokeWidth={1.8} />
                    <Mic className="h-5 w-5" strokeWidth={1.8} />
                    <ImageIcon className="h-5 w-5" strokeWidth={1.8} />
                    <span className="text-[15px] font-semibold">Aa</span>
                    <PlusCircle className="h-5 w-5" strokeWidth={1.8} />
                  </div>
                  <div className="mx-auto mt-2 h-1 w-24 rounded-full bg-black" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
