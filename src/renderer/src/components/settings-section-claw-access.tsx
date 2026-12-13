import { useState } from 'react'
import { clawGrantMatches, type AppSettingsV1, type AppSettingsPatch, type ClawImChannelV1 } from '@shared/app-settings'

export function DesktopThreadAccess({ form, channel, update, selectControlClass }: {
  form: AppSettingsV1; channel: ClawImChannelV1; update: (patch: AppSettingsPatch) => void; selectControlClass: string
}) {
  const [selected, select] = useState('')
  const [target, setTarget] = useState('')
  const zh = form.locale.startsWith('zh')
  const entries = channel.conversations.filter(item => item.senderId && item.chatId)
  const conversation = entries.find(item => item.id === selected)
  const grants = form.claw.im.desktopThreadGrants ?? []
  const save = (desktopThreadGrants: typeof grants) => update({ claw: { im: { desktopThreadGrants } } })
  const threadId = target.trim()
  const valid = conversation && /^[a-zA-Z0-9_-]{1,128}$/.test(threadId) && grants.length < 50 &&
    !grants.some(g => g.threadId === threadId && clawGrantMatches(g, channel, conversation)) &&
    !form.claw.channels.some(c => c.conversations.some(e => e.localThreadId === threadId || e.homeThreadId === threadId))
  return <details>
    <summary>{zh ? '桌面会话授权（仅私聊）' : 'Desktop thread access (private chats only)'}</summary>
    <p>{zh ? '请核对发送者和聊天 ID。授权允许读取和控制指定会话，包括停止任务。' : 'Verify sender and chat IDs. This allows reading and controlling the thread, including stopping tasks.'}</p>
    <select className={selectControlClass} value={selected} onChange={e => select(e.target.value)} aria-label={zh ? '私聊身份' : 'Private identity'}>
      <option value="">{zh ? '选择私聊身份' : 'Choose a private identity'}</option>
      {entries.map(c => <option key={c.id} value={c.id}>{c.senderName} · {c.senderId} / {c.chatId} / {c.remoteThreadId}</option>)}
    </select>
    <label>{zh ? '桌面会话 ID' : 'Desktop thread ID'} <input value={target} onChange={e => setTarget(e.target.value)} /></label>
    <button type="button" disabled={!valid} onClick={() => {
      if (!valid || !conversation) return
      const { chatId, senderId, remoteThreadId } = conversation
      save([...grants, { id: crypto.randomUUID(), channelId: channel.id, provider: channel.provider,
        conversationId: conversation.id, chatId, senderId, remoteThreadId, threadId }])
      setTarget('')
    }}>{zh ? '授权' : 'Grant'}</button>
    {grants.filter(g => g.channelId === channel.id).map(g => <div key={g.id} style={{ overflowWrap: 'anywhere' }}>
      {g.senderId} / {g.chatId} → {g.threadId} <button type="button" onClick={() => save(grants.filter(item => item.id !== g.id))}>{zh ? '撤销' : 'Revoke'}</button>
    </div>)}
  </details>
}
