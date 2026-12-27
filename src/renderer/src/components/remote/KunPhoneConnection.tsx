import { useContext, useState } from 'react'
import { createPortal } from 'react-dom'
import { Smartphone, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { DirectLinkStatus } from '@shared/direct-link'
import { PhoneImContext } from '../chat/PhoneImContext'
import { InfoSection } from '../rooms/ConversationInfoParts'
import { useDialogFocus } from '../use-dialog-focus'
import { DirectMobileLink } from './DirectMobileLink'
import { MobileChannelRow, MobilePairingRequests } from './RemoteMobileLink'
import { MobileGrantRow } from './MobileGrantRow'
import { REMOTE_FOCUS } from './remote-compact-ui'
import { REMOTE_PRIMARY_BUTTON_CLASS } from './remote-panel-ui'
import { useMobileLink, type MobileLink } from './useMobileLink'

export function KunPhoneConnection() {
  const [attempt, retry] = useState(0)
  return <PhoneSession key={attempt} retry={() => retry(n => n + 1)} />
}

function PhoneSession({ retry }: { retry(): void }) {
  const link = useMobileLink()
  return <PhoneDevices key={link.account.state.user?.id ?? 'guest'} link={link} retry={retry} />
}

function PhoneDevices({ link, retry }: { link: MobileLink; retry(): void }) {
  const { t } = useTranslation('common')
  const text = (cn: string, en: string) => link.zh ? cn : en
  const openIm = useContext(PhoneImContext)
  const [direct, setDirect] = useState<DirectLinkStatus | null>()
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const focus = useDialogFocus(close, open)
  const title = text('手机连接', 'Phone connection')
  const account = link.account.state
  const relay = link.signedIn ? link.state : undefined
  const grants = relay?.grants.filter(g => g.purpose !== 'desktop') ?? []
  const pending = link.enabled && relay?.pairings.some(p => p.purpose !== 'desktop')
  const failed = !link.api || link.statusFailed || account.status === 'error' || !!relay?.error ||
    direct === null || direct?.ready === false || !!direct?.error
  const loading = !failed && (account.status === 'loading' || (link.signedIn && !relay) || (link.api?.direct && !direct))
  // Relay online describes this computer, never the phone or the Agent.
  const devices = [
    ...(direct?.grants ?? []).map(g => ({ id: `direct:${g.id}`, name: g.name,
      status: g.online ? text('已配对 · 在线', 'Paired · Online') : text('已配对 · 离线', 'Paired · Offline') })),
    ...grants.map(g => ({ id: `relay:${g.id}`, name: g.name || t('remoteCompact.phone'),
      status: link.statusFailed || relay?.error ? text('已配对 · 状态未知', 'Paired · Status unknown')
        : relay?.online ? text('已配对 · 电脑端在线', 'Paired · Computer online') : text('已配对 · 电脑端离线', 'Paired · Computer offline') }))
  ]
  const manage = devices.length > 0 || pending
  const action = manage ? text('管理设备', 'Manage devices') : text('连接手机', 'Connect phone')
  const summary = failed ? text('设备状态未知，请重试', 'Device status unknown. Try again.')
    : loading ? text('正在读取设备…', 'Loading devices…')
    : pending ? text('有手机等待配对确认', 'Phone awaiting approval')
    : devices.length ? null : text('未配对 · 用手机继续对话、查看任务进度。', 'Not paired · Continue chats and check tasks on your phone.')

  return <InfoSection title={title} action={openIm && <button type="button" className="conversation-info-link" data-phone-im onClick={openIm}>
    {t('clawAddImTargetFeishu')} / {t('clawAddImTargetWeixin')} ›
  </button>}>
    <div className="ds-no-drag min-w-0 space-y-3 rounded-2xl border border-ds-border-muted bg-ds-card p-3 text-left text-xs leading-5 text-ds-muted">
      <div className="flex items-center gap-2 font-medium text-ds-ink"><Smartphone aria-hidden size={15} />{text('这台电脑', 'This computer')}</div>
      <div role="status" className="min-w-0 space-y-1">
        {devices.slice(0, 2).map(device => <div key={device.id} className="flex flex-wrap items-center gap-x-2">
          <bdi className="min-w-0 flex-1 basis-24 truncate font-medium text-ds-ink" title={device.name}>{device.name}</bdi>
          <span>{device.status}</span>
        </div>)}
        {devices.length > 2 && <span>+{devices.length - 2}</span>}
        {summary && <p>{summary}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {failed && <button type="button" className={`conversation-info-link ${REMOTE_FOCUS}`} onClick={retry}>{t('remoteCompact.retry')}</button>}
        {link.api && <button type="button" aria-haspopup="dialog" disabled={Boolean(loading && !manage)} className={`${REMOTE_PRIMARY_BUTTON_CLASS} ${REMOTE_FOCUS} flex-1`} onClick={() => setOpen(true)}>
          {failed && !manage ? text('连接选项', 'Connection options') : action}
        </button>}
      </div>
    </div>
    {createPortal(<div hidden={!open}>
      <div className="ds-no-drag fixed inset-0 z-[80] grid place-items-center bg-black/30 p-3">
        <div {...focus} role="dialog" aria-modal="true" aria-label={title}
          className="max-h-[90vh] w-[440px] max-w-full min-w-0 space-y-3 overflow-y-auto rounded-2xl border border-ds-border bg-ds-sidebar p-4 text-ds-ink shadow-xl [overflow-wrap:anywhere] [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-accent">
          {open && <>
            <header className="flex items-center justify-between"><h2 className="text-sm font-semibold">{title}</h2>
              <button type="button" data-dialog-initial aria-label={t('close')} className={`rounded-lg p-2 hover:bg-ds-hover ${REMOTE_FOCUS}`} onClick={close}><X size={16} /></button>
            </header>
            <p className="text-xs leading-5 text-ds-muted">{text('授权适用于这台电脑。用 Kun 手机端发起请求，或展开手机配对，选择权限后生成一次性配对码。', 'Access applies to this computer. Request access from Kun on your phone, or expand Phone pairing to choose permissions and create a one-time code.')}</p>
            <MobilePairingRequests link={link} />
            {grants.map(grant => <details key={grant.id} className="rounded-xl bg-ds-card p-3 text-sm">
              <summary className="cursor-pointer">{grant.name || t('remoteCompact.phone')}</summary>
              <MobileGrantRow link={link} grant={grant} />
            </details>)}
            <MobileChannelRow link={link} />
          </>}
          <DirectMobileLink link={link} hidden={!open} onStatus={setDirect} />
        </div>
      </div>
    </div>, document.body)}
  </InfoSection>
}
