import { useEffect, useRef, useState } from 'react'
import { QrCode, ShieldCheck } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import * as imProtocol from '@shared/personal-agent-im'
import type { PersonalAgentImRequest, PersonalAgentImResult } from '@shared/personal-agent-im'
import { ClawProviderLogo } from '../icons/ClawProviderLogo'

type Code = Extract<PersonalAgentImResult, { status: 'qr' }>
type Attempt = { roomId: string; cardId: string; attemptId?: string }
type TelegramStart = { action: 'startTelegram'; roomId: string; cardId: string; botToken: string }

// Older desktop builds only have message-card pairing. Don't ask for secrets in those builds.
function pairingPatterns(protocol: Record<string, unknown>) {
  const { directImCard, telegramTokenPattern } = protocol
  if (directImCard instanceof RegExp && telegramTokenPattern instanceof RegExp) return { directImCard, telegramTokenPattern }
}
function validTelegramRequest(input: TelegramStart): input is TelegramStart & PersonalAgentImRequest {
  const patterns = pairingPatterns(imProtocol)
  return patterns?.directImCard.exec(input.cardId)?.[1] === 'telegram' && patterns.telegramTokenPattern.test(input.botToken)
}

function cancel({ roomId, cardId, attemptId }: Attempt) {
  if (attemptId) void window.kunGui.personalAgentIm({ action: 'cancel', roomId, cardId, attemptId }).catch(() => undefined)
}

export function DirectImPairing({ roomId, provider, title, t, onBack, onConnected }: {
  roomId: string; provider: 'weixin' | 'feishu' | 'telegram'; title: string
  t: (cn: string, en: string) => string; onBack: () => void; onConnected: () => void
}) {
  const telegram = provider === 'telegram'
  const [lark, setLark] = useState(false)
  const [qr, setQr] = useState<Code>()
  const [busy, setBusy] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState('')
  const token = useRef<HTMLInputElement>(null)
  const active = useRef<Attempt | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const clock = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  useEffect(() => () => {
    const attempt = active.current
    active.current = undefined
    clearTimeout(timer.current); clearInterval(clock.current)
    if (attempt) cancel(attempt)
  }, [])

  // A single user action owns the code, timer and poll chain. Never put a token in React state.
  async function start() {
    if (active.current) return
    const cardId = `direct_${provider}_${crypto.randomUUID()}`
    let request: PersonalAgentImRequest
    if (telegram) {
      const input: TelegramStart = { action: 'startTelegram', roomId, cardId, botToken: token.current?.value.trim() ?? '' }
      if (token.current) token.current.value = ''
      if (!validTelegramRequest(input)) {
        setError(t('请填写 @BotFather 提供的完整 Bot Token。', 'Enter the complete bot token from @BotFather.'))
        return
      }
      request = input
    } else request = { action: 'start', roomId, cardId, isLark: lark }
    const attempt: Attempt = { roomId, cardId }
    active.current = attempt
    setError(''); setBusy(true)
    function finish(result?: PersonalAgentImResult, expired = false) {
      if (active.current !== attempt) return
      active.current = undefined
      clearTimeout(timer.current); clearInterval(clock.current)
      setQr(undefined); setBusy(false)
      if (result?.status === 'connected') return onConnected()
      cancel(attempt)
      const reason = result?.status === 'error' ? result.message : ''
      if (expired || reason.startsWith('This QR ')) setError(t('二维码已过期，请重新获取。', 'QR code expired. Request a new one.'))
      else if (reason.startsWith('This account ')) setError(t('该账号已绑定，请先断开原连接。', 'This account is already paired. Disconnect it first.'))
      else if (reason.startsWith('Unlock ')) setError(t('请先解锁系统密钥存储，再重试。', 'Unlock your system key store and retry.'))
      else setError(telegram ? t('配对失败，请检查令牌和网络后重试。', 'Pairing failed. Check the token and network, then retry.') : t('连接未完成，请检查网络和授权后重试。', 'Check your network and authorization, then retry.'))
    }
    try {
      const result = await window.kunGui.personalAgentIm(request)
      if (result.status !== 'qr') return finish(result)
      attempt.attemptId = result.attemptId
      // A reply can arrive after the user closed the popover or changed rooms.
      if (active.current !== attempt) return cancel(attempt)
      setBusy(false); setQr(result)
      const tick = () => {
        const left = Math.ceil((result.expiresAt - Date.now()) / 1000)
        if (left <= 0) finish(undefined, true)
        else setSeconds(left)
      }
      const delay = Math.max(3, result.interval) * 1000
      const poll = async () => {
        if (active.current !== attempt) return
        if (Date.now() >= result.expiresAt) return finish(undefined, true)
        try {
          const next = await window.kunGui.personalAgentIm({ action: 'poll', roomId, cardId, attemptId: result.attemptId })
          if (active.current !== attempt) return
          if (next.status === 'pending') timer.current = setTimeout(poll, delay)
          else finish(next)
        } catch { finish() }
      }
      clock.current = setInterval(tick, 1000)
      timer.current = setTimeout(poll, delay)
      tick()
    } catch { finish() }
  }
  if (!pairingPatterns(imProtocol)) return <p role="alert">{t('此版本暂不支持从顶栏配对，请更新并重启 Kun 桌面端。', 'Update and restart Kun desktop to pair from the chat header.')}</p>
  const app = provider === 'feishu' ? lark ? 'Lark' : t('飞书', 'Feishu') : title
  return <div className="direct-im-pair">
    {qr ? <>
      <b>{telegram ? t('扫码后在 Telegram 中点击 Start', 'Scan and tap Start in Telegram') : t(`打开${app}扫一扫并确认授权`, `Scan with ${app} and approve on your phone`)}</b>
      <div className="im-code"><QRCodeSVG value={qr.url} size={186} level="M" marginSize={4} /></div>
      <small>{t('等待扫码', 'Waiting for scan')} · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</small>
      <p>{t('二维码仅供本人使用，请勿分享。', 'Keep this code private. Do not share it.')}</p>
      <button type="button" className="im-link" onClick={onBack}>{t('取消连接', 'Cancel pairing')}</button>
    </> : <>
      <ClawProviderLogo provider={provider} className="direct-im-logo" />
      {provider === 'feishu' && <div className="im-modes">{[false, true].map(isLark => <button type="button" disabled={busy} key={String(isLark)}
        aria-pressed={isLark === lark} onClick={() => setLark(isLark)}>{isLark ? t('Lark 国际版', 'Lark') : t('飞书', 'Feishu')}</button>)}</div>}
      {telegram ? <>
        <p>{t('在 Telegram 中向 @BotFather 发送 /newbot，创建专用机器人。粘贴令牌后，用手机扫码并点击 Start。', 'Send /newbot to @BotFather in Telegram to create a dedicated bot. Paste its token, then scan and tap Start.')}</p>
        <label>Bot Token<input type="password" ref={token} disabled={busy} autoComplete="off" spellCheck={false} autoCapitalize="none"
          placeholder={t('粘贴 Bot Token', 'Paste bot token')} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void start() } }} /></label>
      </> : <p>{provider === 'weixin' ? t('请使用个人微信扫码，不是企业微信。不会读取你的个人聊天记录。', 'Use personal WeChat, not WeCom. Your chat history is not accessed.') : t('请选择手机版本，获取二维码后扫码确认授权。', 'Choose your mobile app, then scan the code to authorize.')}</p>}
      <div className="im-info"><ShieldCheck size={17} />{t('授权信息由本机系统保护，不会发到对话中。', 'Credentials are protected on this device and kept out of chat.')}</div>
      {error && <p role="alert">{error}</p>}
      <button type="button" className="im-primary" disabled={busy} onClick={() => void start()}><QrCode size={17} />
        {busy ? t('正在获取…', 'Requesting…') : error ? t('重新获取二维码', 'Request a new code') : t(`获取${app}二维码`, `Get ${app} QR code`)}</button>
    </>}
  </div>
}
