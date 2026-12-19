import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement
} from 'react'
import { Check, ChevronDown } from 'lucide-react'
import {
  KubaiBriefcase as Briefcase,
  KubaiCode as Code2,
  KubaiMessagesSquare as MessagesSquare
} from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import { useRoomAttentionCount } from '../rooms/useRoomEvents'
import { useWorkspaceModeThumb } from './use-workspace-mode-thumb'
import { useChatStore } from '../../store/chat-store'
import { leaveCodeEntry, useAgentChatNavigationStore } from '../rooms/agent-chat-navigation'
import { preloadWorkbenchMode } from '../workbench/workbench-mode-stages'

type Props = {
  activeView:
    | 'chat'
    | 'write'
    | 'rooms'
    | 'design'
    | 'claw'
    | 'board'
    | 'schedule'
    | 'workflow'
    | 'subagents'
    | 'ade'
  onCodeOpen: () => void
  onWriteOpen: () => void
  onAdeOpen?: () => void
  disabled?: boolean
  disabledReason?: string
  /** Collapses the 3-segment pill into the active mode + dropdown chevron when space is tight. */
  compactDropdown?: boolean
}

/**
 * Code, Work and Chats share one pill switch. Chats is the agent-chat route (private,
 * group and assistant conversations); the retired Rooms route is still shown as Code.
 */
type WorkspaceMode = 'chat' | 'write' | 'chats'

export function WorkspaceModeTabs({
  activeView,
  onCodeOpen,
  onWriteOpen,
  disabled = false,
  disabledReason,
  compactDropdown = false
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const roomAttention = useRoomAttentionCount()
  // A conversation opened from Code's 小 Kun row still belongs to the Code tab.
  const codeEntry = useAgentChatNavigationStore((state) => state.codeEntry)
  const inChats = useChatStore((state) => state.route === 'agent-chat') && !codeEntry
  const rootRef = useRef<HTMLDivElement>(null)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const selectedMode: WorkspaceMode =
    inChats ? 'chats' : activeView === 'write' ? 'write' : 'chat'
  const options = [
    { id: 'chat' as const, label: t('code'), Icon: Code2 },
    { id: 'write' as const, label: t('workspaceModeWorkLabel'), Icon: Briefcase },
    { id: 'chats' as const, label: t('workspaceModeChatsLabel'), Icon: MessagesSquare }
  ]
  const selectedIndex = options.findIndex((option) => option.id === selectedMode)
  const activeOption = options[selectedIndex] ?? options[0]!
  const modesAriaLabel = `${t('code')} / ${t('workspaceModeWorkLabel')} / ${t('workspaceModeChatsLabel')}`

  const thumbRef = useWorkspaceModeThumb(rootRef, tabRefs, compactDropdown ? -1 : selectedIndex)

  useEffect(() => {
    if (!dropdownOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return
      setDropdownOpen(false)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') setDropdownOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [dropdownOpen])

  useEffect(() => {
    if (!compactDropdown) setDropdownOpen(false)
  }, [compactDropdown])

  const selectMode = (mode: WorkspaceMode): void => {
    if (mode === 'write') {
      if (activeView !== 'write') onWriteOpen()
      return
    }
    if (mode === 'chats') {
      // The last conversation stays selected in its store, so the route alone reopens it.
      if (codeEntry) leaveCodeEntry()
      else if (!inChats) useChatStore.getState().setRoute('agent-chat')
      return
    }
    // Automation, board, artifacts and Colab views map to the Code tab but are not
    // Code itself, and a conversation is not a Code task: picking Code returns to the task.
    const currentRoute = useChatStore.getState().route
    if (inChats || activeView !== 'chat' || currentRoute !== 'chat') onCodeOpen()
  }

  const warmMode = (mode: WorkspaceMode): void => {
    if (!disabled && mode !== selectedMode && mode !== 'chat') preloadWorkbenchMode(mode)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? options.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + options.length) % options.length
    tabRefs.current[next]?.focus()
  }

  if (compactDropdown) {
    const ActiveIcon = activeOption.Icon
    const unreadChats = selectedMode !== 'chats' && roomAttention > 0
    return (
      <div
        ref={rootRef}
        data-workspace-mode-trigger
        data-workspace-mode={selectedMode}
        data-workspace-mode-compact="true"
        className="kun-mode-compact ds-no-drag relative"
      >
        <button
          type="button"
          data-cursor-spotlight-target
          disabled={disabled}
          title={disabled ? disabledReason : modesAriaLabel}
          aria-label={`${activeOption.label} · ${modesAriaLabel}`}
          aria-haspopup="menu"
          aria-expanded={dropdownOpen}
          onClick={() => setDropdownOpen((open) => !open)}
          className="kun-mode-compact-trigger"
        >
          <ActiveIcon
            aria-hidden
            className="kun-mode-tab-icon h-[16px] w-[16px] shrink-0"
            data-workspace-mode={selectedMode}
            strokeWidth={1.8}
          />
          <span className="kun-mode-tab-label">{activeOption.label}</span>
          {unreadChats ? <span aria-hidden className="kun-mode-compact-dot" /> : null}
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ds-muted" strokeWidth={1.9} aria-hidden="true" />
        </button>
        {dropdownOpen ? (
          <div className="ds-win-flyout-sheet kun-mode-compact-menu" role="menu" aria-label={modesAriaLabel}>
            {options.map(({ id, label, Icon }) => {
              const selected = id === selectedMode
              const unread = id === 'chats' && !selected && roomAttention > 0
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  data-workspace-mode={id}
                  className={`ds-win-flyout-row ${selected ? 'is-selected' : ''}`}
                  onPointerEnter={(event) => { if (event.pointerType !== 'touch') warmMode(id) }}
                  onClick={() => {
                    warmMode(id)
                    selectMode(id)
                    setDropdownOpen(false)
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                    <span className="truncate">{label}</span>
                    {unread ? <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-accent" /> : null}
                  </span>
                  {selected ? <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2.1} aria-hidden="true" /> : null}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      role="tablist"
      aria-label={modesAriaLabel}
      data-workspace-mode-trigger
      data-workspace-mode={selectedMode}
      data-cursor-spotlight-target
      className="kun-mode-pill ds-no-drag"
      title={disabled ? disabledReason : undefined}
    >
      <span ref={thumbRef} aria-hidden className="kun-mode-thumb" />
      {options.map(({ id, label, Icon }, index) => {
        const selected = id === selectedMode
        const unread = id === 'chats' && !selected && roomAttention > 0
        if (compactDropdown) {
    const ActiveIcon = activeOption.Icon
    const unreadChats = selectedMode !== 'chats' && roomAttention > 0
    return (
      <div
        ref={rootRef}
        data-workspace-mode-trigger
        data-workspace-mode={selectedMode}
        data-workspace-mode-compact="true"
        className="kun-mode-compact ds-no-drag relative"
      >
        <button
          type="button"
          data-cursor-spotlight-target
          disabled={disabled}
          title={disabled ? disabledReason : modesAriaLabel}
          aria-label={`${activeOption.label} · ${modesAriaLabel}`}
          aria-haspopup="menu"
          aria-expanded={dropdownOpen}
          onClick={() => setDropdownOpen((open) => !open)}
          className="kun-mode-compact-trigger"
        >
          <ActiveIcon
            aria-hidden
            className="kun-mode-tab-icon h-[16px] w-[16px] shrink-0"
            data-workspace-mode={selectedMode}
            strokeWidth={1.8}
          />
          <span className="kun-mode-tab-label">{activeOption.label}</span>
          {unreadChats ? <span aria-hidden className="kun-mode-compact-dot" /> : null}
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ds-muted" strokeWidth={1.9} aria-hidden="true" />
        </button>
        {dropdownOpen ? (
          <div className="ds-win-flyout-sheet kun-mode-compact-menu" role="menu" aria-label={modesAriaLabel}>
            {options.map(({ id, label, Icon }) => {
              const selected = id === selectedMode
              const unread = id === 'chats' && !selected && roomAttention > 0
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  data-workspace-mode={id}
                  className={`ds-win-flyout-row ${selected ? 'is-selected' : ''}`}
                  onPointerEnter={(event) => { if (event.pointerType !== 'touch') warmMode(id) }}
                  onClick={() => {
                    warmMode(id)
                    selectMode(id)
                    setDropdownOpen(false)
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                    <span className="truncate">{label}</span>
                    {unread ? <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-accent" /> : null}
                  </span>
                  {selected ? <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2.1} aria-hidden="true" /> : null}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
    )
  }

  return (
          <button
            key={id}
            ref={(node) => {
              tabRefs.current[index] = node
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={unread ? `${label} · ${t('roomsAttention')}` : label}
            data-workspace-mode={id}
            data-selected={selected ? 'true' : 'false'}
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            title={disabled ? disabledReason : label}
            onPointerEnter={(event) => { if (event.pointerType !== 'touch') warmMode(id) }}
            onFocus={() => warmMode(id)}
            onClick={() => { warmMode(id); selectMode(id) }}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className="kun-mode-tab"
          >
            <Icon aria-hidden className="kun-mode-tab-icon h-[17px] w-[17px] shrink-0" strokeWidth={1.8} />
            {selected ? <span className="kun-mode-tab-label">{label}</span> : null}
            {unread ? <span aria-hidden className="kun-mode-tab-dot" /> : null}
          </button>
        )
      })}
    </div>
  )
}
