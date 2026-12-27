import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, Monitor, ShieldCheck, Smartphone, X } from 'lucide-react'
import type { PersonalAgentImResult } from '@shared/personal-agent-im'
import { ClawProviderLogo } from '../icons/ClawProviderLogo'
import { RoomPopover } from './RoomPopover'
import { DirectImPairing } from './DirectImPairing'
import { ImCommandSettings } from './ImCommandSettings'
import './rooms-direct-im.css'

const platforms = ['weixin', 'feishu', 'telegram'] as const
type Platform = typeof platforms[number]
type Target = Extract<PersonalAgentImResult, { status: 'targets' }>['targets'][number]
type Status = Extract<PersonalAgentImResult, { status: 'connected' }>
type Choice = { provider: Platform; target?: Target }
type Translate = (cn: string, en: string) => string

export function RoomDirectImConnections({ roomId, name }: { roomId: string; name: string }) {
  const { i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const t: Translate = (cn, en) => zh ? cn : en
  const [targets, setTargets] = useState<Target[]>()
  const [failed, setFailed] = useState(false)
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const seq = ++revision.current
    try {
      const result = await window.kunGui.personalAgentIm({ action: 'targets' })
      if (result.status !== 'targets') throw new Error()
      if (seq !== revision.current) return
      setTargets(result.targets.filter(item => item.roomId === roomId && platforms.some(p => p === item.provider)))
      setFailed(false)
    } catch { if (seq === revision.current) setFailed(true) }
  }, [roomId])
  useEffect(() => {
    void refresh()
    window.addEventListener?.('focus', refresh)
    return () => { ++revision.current; window.removeEventListener?.('focus', refresh) }
  }, [refresh])
  const connected = new Set(targets?.map(item => item.provider))
  const names = { weixin: t('微信', 'WeChat'), feishu: t('飞书', 'Feishu'), telegram: 'Telegram' }
  const linked = platforms.filter(p => connected.has(p))
  const short = !linked.length ? t('连接手机', 'Connect phone') : linked.length === 1 ? names[linked[0]]
    : t(`${linked.length} 个平台`, `${linked.length} platforms`)
  const label = t('连接微信 / 飞书 / Telegram', 'Connect WeChat / Feishu / Telegram')
  return <RoomPopover className="direct-im-trigger" width={400} maxHeight={580} align="end" unmountOnClose
    label={linked.length ? `${label} · ${linked.map(p => names[p]).join(', ')}` : label} trigger={<>
      {linked.length ? <span className="direct-im-logos">{linked.map(p =>
        <ClawProviderLogo key={p} provider={p} className="direct-im-logo" />)}</span> : <Smartphone size={16} aria-hidden="true" />}
      <span className="direct-im-text">{short}</span>
      {linked.length ? <span className="direct-im-dot" aria-hidden="true" /> : null}
    </>}>
    {close => <ConnectionPanel {...{ roomId, name, targets, failed, refresh, close, t, zh }} />}
  </RoomPopover>
}

function ConnectionPanel({ roomId, name, targets, failed, refresh, close, t, zh }: {
  roomId: string; name: string; targets?: Target[]; failed: boolean; refresh: () => Promise<void>; close: () => void; t: Translate; zh: boolean
}) {
  const [choice, select] = useState<Choice>()
  const [notice, tell] = useState('')
  const row = useRef<HTMLButtonElement | null>(null)
  const last = useRef<string>('')
  const titles = { weixin: t('微信', 'WeChat'), feishu: t('飞书 / Lark', 'Feishu / Lark'), telegram: 'Telegram' }
  const hints = { weixin: t('使用个人微信扫码', 'Scan with personal WeChat'), feishu: t('选择版本后扫码', 'Choose a version and scan'), telegram: t('用 Bot Token 配对', 'Pair with a bot token') }
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => { if (!choice) row.current?.focus() }, [choice])
  const finish = (message: string) => { tell(message); select(undefined); void refresh() }
  const title = !choice ? t('连接聊天平台', 'Chat platforms') :
    (choice.target ? t('管理 ', 'Manage ') : t('连接 ', 'Connect ')) + titles[choice.provider]
  return <section className="direct-im">
    <div className="direct-im-bar">
      {choice && <button type="button" aria-label={t('返回', 'Back')} onClick={() => finish('')}><ChevronLeft size={18} /></button>}
      <strong>{title}</strong>
      <button type="button" aria-label={t('关闭', 'Close')} onClick={close}><X size={17} /></button>
    </div>
    {!choice ? <>
      <p>{t(`在手机上继续与 ${name} 的这段对话。`, `Continue this conversation with ${name} on your phone.`)}</p>
      {notice && <div role="status" className="direct-im-notice">{notice}</div>}
      {failed && <p role="alert">{t('无法读取连接，请检查桌面服务。', 'Could not load connections. Check the desktop app.')} <button type="button" className="im-link" onClick={() => void refresh()}>{t('重试', 'Retry')}</button></p>}
      <div className="direct-im-list">{platforms.map(provider => {
        const active = targets?.filter(item => item.provider === provider) ?? []
        const rows: (Target | undefined)[] = active.length ? active : [undefined]
        return rows.map(target => {
          const id = target?.connectionId ?? provider
          const action = target ? t('管理', 'Manage') : t('连接', 'Connect')
          const suffix = active.length > 1 ? ` · ${id.slice(-6)}` : ''
          return <button key={id} type="button" className="direct-im-row" disabled={!targets || failed}
            ref={id === last.current ? row : undefined} aria-label={`${action} ${titles[provider]}${suffix}`}
            onClick={() => { last.current = id; select({ provider, target }); tell('') }}>
            <ClawProviderLogo provider={provider} className="direct-im-logo" />
            <span><b>{titles[provider]}</b>{target ? <small className="im-ok">{t('已连接', 'Connected')}{suffix}</small> : <small>{hints[provider]}</small>}</span>
            <span className="im-action">{action}</span>
          </button>
        })
      })}</div>
      <div className="im-info"><ShieldCheck size={17} />{t('仅接受已授权账号的私聊，共用当前对话和记忆。审批、文件和任务卡片请在 Kun 中查看。', 'Only the paired account can chat privately using this conversation and memory. Review approvals, files and tasks in Kun.')}</div>
    </> : choice.target ? <ManageConnection target={choice.target} zh={zh} t={t} close={close}
      onDisconnected={() => finish(t('已断开连接', 'Disconnected'))} refresh={refresh} /> :
      <DirectImPairing roomId={roomId} provider={choice.provider} title={titles[choice.provider]} t={t}
        onBack={() => finish('')} onConnected={() => finish(t(`${titles[choice.provider]} 已连接，可在手机上发消息试试。`, `${titles[choice.provider]} connected. Send a message from your phone.`))} />}
    <div className="im-foot"><Monitor size={14} />{t('收发消息时，请保持 Kun 桌面端打开', 'Keep Kun open on your desktop to send and receive messages.')}</div>
  </section>
}

function ManageConnection({ target, zh, t, close, onDisconnected, refresh }: {
  target: Target; zh: boolean; t: Translate; close: () => void; onDisconnected: () => void; refresh: () => Promise<void>
}) {
  const { roomId, cardId, connectionId } = target
  const [status, setStatus] = useState<Status>()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const version = useRef(0)
  const update = useCallback(async (action: 'status' | 'progress' | 'disconnect', progress = false) => {
    const current = ++version.current
    setBusy(true)
    try {
      const next = await window.kunGui.personalAgentIm(action === 'progress'
        ? { action, roomId, cardId, connectionId, progress } : { action, roomId, cardId })
      if (action === 'disconnect') void refresh()
      if (current !== version.current) return
      if (next.status === 'disconnected') return onDisconnected()
      if (next.status !== 'connected' || next.connectionId !== connectionId) throw new Error()
      setStatus(next); setError(false)
    } catch { if (current === version.current) setError(true) }
    finally { if (current === version.current) setBusy(false) }
  }, [roomId, cardId, connectionId, onDisconnected, refresh])
  const load = useRef(update)
  useEffect(() => {
    void load.current('status')
    return () => { ++version.current }
  }, [])
  const time = (at?: number) => at ? new Date(at).toLocaleString() : '—'
  return <div className="direct-im-manage">
    {error && <p role="alert">{t('操作未完成，请重试。', 'Could not complete the operation. Try again.')}</p>}
    <div className="im-times"><span>{t('最近收到', 'Last received')}<b>{time(status?.receivedAt)}</b></span>
      <span>{t('最近发出', 'Last sent')}<b>{time(status?.sentAt)}</b></span></div>
    <button type="button" className="im-link" disabled={busy} onClick={() => void update('status')}>{t('刷新状态', 'Refresh status')}</button>
    {(status?.globalWarning || status?.errorAt) && <p role="alert">{t('请检查平台连接。', 'Check platform connectivity.')}</p>}
    {!!status?.uncertain && <p role="alert">{t('有回复尚未确认，请查看桌面对话。不会自动重发。', 'Check the desktop chat for unconfirmed replies. They will not be resent automatically.')}</p>}
    {status && <><label className="im-progress">{t('发送任务进度', 'Send task progress')}
      <input type="checkbox" role="switch" checked={status.progress !== false} disabled={busy} onChange={e => void update('progress', e.target.checked)} /></label>
      <small>{t('关闭后仍会收到审批提醒和任务结果。', 'Approval reminders and results are always sent.')}</small>
      <ImCommandSettings {...{ roomId, cardId, connectionId, zh }} /></>}
    {confirm && <p role="alert">{t('确认断开？此账号将无法继续收发消息。', 'Disconnect this account? Messages will stop in both directions.')}</p>}
    <div className="im-buttons"><button type="button" disabled={busy} className="im-danger" onClick={() => confirm ? void update('disconnect') : setConfirm(true)}>
      {confirm ? t('确认断开', 'Confirm disconnect') : t('断开连接', 'Disconnect')}</button>
      <button type="button" className="im-action" onClick={() => confirm ? setConfirm(false) : close()}>{confirm ? t('取消', 'Cancel') : t('完成', 'Done')}</button></div>
  </div>
}
