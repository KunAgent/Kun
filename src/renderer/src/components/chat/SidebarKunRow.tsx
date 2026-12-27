import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '../../store/chat-store'
import { closeAssistantConversation } from '../assistants/assistant-navigation'
import { openCodeEntryConversation, useAgentChatNavigationStore } from '../rooms/agent-chat-navigation'
import { resolveKunRoomId } from '../rooms/kun-room'
import { ListChecks } from 'lucide-react'
import { openSessionWatch, useWatchStore, watchAvailable } from '../rooms/session-watch'
import { useRoomSidebar } from '../rooms/useRoomSidebar'
import { conversationHasUnread } from './sidebar-agent-chats'
import { SidebarNavRow } from './SidebarCodeNav'
import { groupHandoffs } from '../rooms/workbench-handoffs'

const PRIVATE_CHATS = { kind: 'agents' } as const

/** Side profile of 小 Kun, drawn to match the 16px sidebar icons. */
function KunBirdIcon(): ReactElement {
  return <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.8}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 13.6c1.35.55 2.35.52 3.35-.1C6.77 9.28 9.35 6.5 13.2 6.5c2.95 0 5.15 1.63 6.08 4l2.1 1.32-1.78 1.23c-.36 4.04-3.44 6.44-7.45 6.44C8.14 19.49 4.84 17.54 3 13.6Z"
      fill="currentColor" fillOpacity={0.16} />
    <path d="M13.1 6.5c0-1.56.76-2.77 2.21-3.3" />
    <circle cx="15.62" cy="10.95" r="1.12" fill="currentColor" stroke="none" />
  </svg>
}

/** 小 Kun's private chat as a Code nav row, right under 新建任务. It stays listed in 对话 too. */
export function SidebarKunRow({ runtimeReady }: { runtimeReady: boolean }): ReactElement {
  const { t } = useTranslation('common')
  const inChatRoute = useChatStore((state) => state.route === 'agent-chat')
  const codeEntry = useAgentChatNavigationStore((state) => state.codeEntry)
  const active = inChatRoute && codeEntry
  const [kunRoomId, setKunRoomId] = useState<string | null>(null)
  const watch = useWatchStore(({ counts }) => runtimeReady ? counts : null)
  const selected = useWatchStore(s => !!s.intent)
  useEffect(() => {
    if (!runtimeReady) return
    let cancelled = false
    setKunRoomId(null)
    void resolveKunRoomId().then((id) => { if (!cancelled) setKunRoomId(id) }, () => undefined)
    return () => { cancelled = true }
  }, [runtimeReady])
  const page = useRoomSidebar(PRIVATE_CHATS, '', runtimeReady && kunRoomId !== null)
  const entry = kunRoomId ? page.entries.find((item) => item.roomId === kunRoomId) : undefined
  const working = Boolean(entry && !entry.deleted && entry.runningCount > 0)
  const unread = Boolean(entry && !active && conversationHasUnread(entry))

  const { counts, confirmOnly } = groupHandoffs(entry && !entry.deleted ? entry.workbenchTasks ?? [] : [])

  const open = (): void => {
    closeAssistantConversation()
    void openCodeEntryConversation(async () => {
      const id = await resolveKunRoomId()
      setKunRoomId(id)
      return id
    })
  }

  return <>
  <SidebarNavRow
    icon={<KunBirdIcon />}
    label={t('sidebarKun')}
    active={active}
    disabled={!runtimeReady}
    onClick={open}
    trailing={counts.needs
      ? <span className="sidebar-kun-needs">{t(confirmOnly ? 'roomsHandoffsConfirm' : 'roomsHandoffsNeeds', { count: counts.needs })}</span>
      : working
      ? <span className="sidebar-kun-working" role="img" aria-label={t('conversationReplying')} />
      : unread ? <span className="sidebar-kun-unread" role="img" aria-label={t('roomsUnread')} /> : null}
  />
  {watchAvailable() && <SidebarNavRow icon={<ListChecks size={16} />} label={t('watch.title')}
    active={selected} disabled={!runtimeReady} onClick={() => openSessionWatch({})}
    trailing={watch?.needs ? <span className="sidebar-kun-needs">{t('roomsHandoffsNeeds', { count: watch.needs })}</span>
      : watch?.active ? <span aria-label={t('watch.active', { count: watch.active })}>{watch.active}</span> : null} />}
  </>
}
