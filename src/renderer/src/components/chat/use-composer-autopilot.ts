import { useCallback, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { getProvider } from '../../agent/registry'
import type { NormalizedThread } from '../../agent/types'
import { normalizeWorkspaceRoot } from '../../lib/workspace-path'
import { useConversationBoard } from '../../project-board/conversation-board-store'
import { useProjectBoardStore } from '../../project-board/project-board-store'
import { useChatStore } from '../../store/chat-store'
import type { AppRoute } from '../../store/chat-store-types'
import { useTopicBriefStore } from '../../topic-brief/topic-brief-store'
import type { ComposerTaskSurface } from './FloatingComposerTaskSurfacePicker'

const CHIEF_CAPABLE_TRANSPORTS = new Set([
  'native-loop',
  'agent-sdk',
  'cursor-sdk',
  'acp'
])

export type ComposerAutopilotAdeContext = {
  harnessId?: string
  harnessLabel?: string
  rows?: readonly AdeHarnessRow[]
}

export type UseComposerAutopilotResult = {
  showAutopilotMenuOption: boolean
  autopilotEnabled: boolean
  autopilotToggling: boolean
  autopilotChiefSupported: boolean
  autopilotDisabled: boolean
  autopilotLabel: string
  autopilotTooltip: string
  toggleAutopilot: () => Promise<boolean>
}

export function isAutopilotChiefSupported(
  selectedHarnessId: string | undefined,
  harnessRows: readonly AdeHarnessRow[] | undefined
): boolean {
  if (!selectedHarnessId || selectedHarnessId === 'kun' || selectedHarnessId === 'deepseek-harness') {
    return true
  }
  const selectedHarnessRow = harnessRows?.find((row) => row.definition.id === selectedHarnessId)
  if (!selectedHarnessRow) return true
  return CHIEF_CAPABLE_TRANSPORTS.has(selectedHarnessRow.definition.transport)
}

/**
 * Owns Autopilot (wishing-well) state, toggle side-effects, and background brief/board
 * synchronization for the composer lifecycle independently of whether the "+" menu is open.
 */
export function useComposerAutopilot({
  activeThreadId,
  activeThread,
  adeComposer,
  busy,
  canCompose,
  effectiveWorkspaceRoot,
  route,
  runtimeReady,
  side,
  taskSurface,
  onAutopilotEnabled
}: {
  activeThreadId: string | null
  activeThread: NormalizedThread | null
  adeComposer?: ComposerAutopilotAdeContext | null
  busy: boolean
  canCompose: boolean
  effectiveWorkspaceRoot: string
  route: AppRoute
  runtimeReady: boolean
  side: boolean
  taskSurface?: ComposerTaskSurface
  onAutopilotEnabled?: () => void
}): UseComposerAutopilotResult {
  const { t } = useTranslation('common')
  const autopilotEnabled = useTopicBriefStore((state) =>
    activeThreadId ? state.briefByThreadId[activeThreadId]?.autopilot === true : state.draftAutopilot
  )
  const draftAutopilot = useTopicBriefStore((state) => state.draftAutopilot)
  const setDraftAutopilot = useTopicBriefStore((state) => state.setDraftAutopilot)
  const autopilotToggling = useTopicBriefStore((state) =>
    activeThreadId ? state.busyByThreadId[activeThreadId] === true : false
  )
  const loadBrief = useTopicBriefStore((state) => state.loadBrief)
  const storeToggleAutopilot = useTopicBriefStore((state) => state.toggleAutopilot)
  const loadBoard = useProjectBoardStore((state) => state.loadBoard)
  const hasActiveBoardWork = useProjectBoardStore((state) => {
    const root = normalizeWorkspaceRoot(effectiveWorkspaceRoot)
    if (!root || !activeThreadId) return false
    return (state.snapshotByWorkspace[root]?.cards ?? []).some(
      (card) => !card.archived && card.source.threadId === activeThreadId && card.status !== 'completed'
    )
  })
  // Inline task links and dispatch cards need the conversation snapshot even
  // when the user has never opened the Tasks panel.
  const loadTasks = useConversationBoard((state) => state.load)
  useEffect(() => {
    if (!activeThreadId || !runtimeReady || side || (route !== 'chat' && route !== 'ade')) return
    const workspace = normalizeWorkspaceRoot(effectiveWorkspaceRoot)
    if (workspace) void loadTasks({ threadId: activeThreadId, workspace })
  }, [activeThreadId, effectiveWorkspaceRoot, runtimeReady, side, route, loadTasks])

  const prevBusyRef = useRef(busy)
  const onAutopilotEnabledRef = useRef(onAutopilotEnabled)
  onAutopilotEnabledRef.current = onAutopilotEnabled

  // Clear an unsubmitted draft toggle if the user navigates into an existing thread.
  useEffect(() => {
    if (activeThreadId && draftAutopilot) {
      setDraftAutopilot(false)
    }
  }, [activeThreadId, draftAutopilot, setDraftAutopilot])

  useEffect(() => {
    if (!activeThreadId || !runtimeReady || side) return
    void loadBrief(activeThreadId)
  }, [activeThreadId, runtimeReady, side, loadBrief])

  useEffect(() => {
    const wasBusy = prevBusyRef.current
    prevBusyRef.current = busy
    if (wasBusy && !busy && activeThreadId && runtimeReady && !side) {
      void loadBrief(activeThreadId)
      const root = normalizeWorkspaceRoot(effectiveWorkspaceRoot)
      if (root) void loadBoard(root, { force: true })
    }
  }, [busy, activeThreadId, effectiveWorkspaceRoot, runtimeReady, side, loadBrief, loadBoard])

  // Refresh inline decisions while background workers run, even if the main turn is idle.
  useEffect(() => {
    if (!activeThreadId || !runtimeReady || side || (!autopilotEnabled && !hasActiveBoardWork && !busy)) return
    const root = normalizeWorkspaceRoot(effectiveWorkspaceRoot)
    const refresh = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState && document.visibilityState !== 'visible') {
        return
      }
      void loadBrief(activeThreadId)
      if (root) void loadBoard(root, { force: true })
    }
    const interval = globalThis.setInterval(refresh, 8_000)
    const hasFocusListener = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
    if (hasFocusListener) window.addEventListener('focus', refresh)
    return () => {
      globalThis.clearInterval(interval)
      if (hasFocusListener && typeof window.removeEventListener === 'function') {
        window.removeEventListener('focus', refresh)
      }
    }
  }, [activeThreadId, busy, effectiveWorkspaceRoot, autopilotEnabled, hasActiveBoardWork, runtimeReady, side, loadBrief, loadBoard])

  const showAutopilotMenuOption = !side && (route === 'chat' || route === 'ade') && taskSurface !== 'design'
  const selectedHarnessId = adeComposer?.harnessId ?? activeThread?.harnessId
  const harnessRows = adeComposer?.rows
  const selectedHarnessRow = selectedHarnessId
    ? harnessRows?.find((row) => row.definition.id === selectedHarnessId)
    : undefined
  const autopilotChiefSupported = isAutopilotChiefSupported(selectedHarnessId, harnessRows)
  const unsupportedAgentLabel = selectedHarnessRow?.definition.displayName || adeComposer?.harnessLabel || selectedHarnessId || ''

  const autopilotLabel = t('autopilotMenuLabel', { defaultValue: 'Autopilot' })
  const autopilotTooltip = !autopilotChiefSupported && !autopilotEnabled
    ? t('autopilotChiefUnsupportedHint', {
        agent: unsupportedAgentLabel,
        defaultValue: '{{agent}} cannot act as the Autopilot Chief directly because Kun dispatch tools are not bridged on its transport. Switch the main conversation to Kun, Claude Code, Cursor, OpenCode, or Antigravity ({{agent}} can still run as a delegated background Worker).'
      })
    : autopilotEnabled
      ? t('autopilotEnabledHint', {
          defaultValue: 'Autopilot is ON: Chief splits tasks into isolated workers, runs checks & review, and merges into the local branch automatically.'
        })
      : t('autopilotDisabledHint', {
          defaultValue: 'Turn on Autopilot (wishing-well mode): dispatch demands to background workers and auto-merge verified changes.'
        })

  const autopilotDisabled =
    !runtimeReady ||
    autopilotToggling ||
    (!autopilotEnabled && ((!canCompose && !activeThreadId) || !autopilotChiefSupported))

  const toggleAutopilot = useCallback(async (): Promise<boolean> => {
    if (autopilotDisabled) return autopilotEnabled
    const nowEnabled = await storeToggleAutopilot(activeThreadId, busy)
    if (!nowEnabled) return false
    onAutopilotEnabledRef.current?.()
    if (!activeThreadId) {
      const chatState = useChatStore.getState()
      useChatStore.setState({
        composerCollaborationEnabled: true,
        composerProjectCollaborationExplicitWorkspaceRoot: normalizeWorkspaceRoot(chatState.workspaceRoot)
      })
      return true
    }
    if (!busy) {
      const chatState = useChatStore.getState()
      const thread = chatState.threads.find((item) => item.id === activeThreadId)
      if (thread && thread.collaboration?.enabled !== true) {
        const provider = getProvider()
        if (provider.updateThreadCollaboration) {
          await provider.updateThreadCollaboration(activeThreadId, true).then((patched) => {
            useChatStore.setState((state) => ({
              threads: state.threads.map((item) => item.id === activeThreadId
                ? { ...item, collaboration: patched.collaboration } : item),
              adeThreads: state.adeThreads.map((item) => item.id === activeThreadId
                ? { ...item, collaboration: patched.collaboration } : item)
            }))
          }).catch(() => undefined)
        }
      }
    }
    return true
  }, [activeThreadId, autopilotDisabled, autopilotEnabled, busy, storeToggleAutopilot])

  return {
    showAutopilotMenuOption,
    autopilotEnabled,
    autopilotToggling,
    autopilotChiefSupported,
    autopilotDisabled,
    autopilotLabel,
    autopilotTooltip,
    toggleAutopilot
  }
}
