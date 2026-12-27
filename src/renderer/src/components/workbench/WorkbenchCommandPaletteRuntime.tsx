import type { ReactElement } from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { resolveKeyboardShortcutBindings } from '@shared/keyboard-shortcuts'
import type { AppRoute, SettingsRouteSection } from '../../store/chat-store-types'
import type { ExtensionRightRailViewEntry } from '../../extensions/contribution-registry'
import { useKeyboardShortcutSettings } from '../../lib/keyboard-shortcut-settings'
import { openChatFind } from '../chat/chat-find'
import { canTargetWorkbenchThread, selectProjectPreview, useProjectPreview } from '../../history-reference/project-preview-state'
import { CommandPaletteOverlay } from '../../palette/CommandPaletteOverlay'
import { KeyboardShortcutsModal } from './KeyboardShortcutsModal'
import { useRecentThreadShortcut } from './useRecentThreadShortcut'
import type { PaletteSourcesInput } from '../../palette/palette-sources'
import { useCommandPaletteStore } from '../../palette/palette-store'
import { useWorkbenchCommandPalette } from '../../palette/useWorkbenchCommandPalette'
import { COMPOSER_FOCUS_REQUEST_EVENT, getSlashQuery } from '../chat/floating-composer-commands'
import { readComposerDraft, useComposerDraftStore } from '../../store/composer-draft-store'
import {
  runWorkbenchShortcutCommand,
  useWorkbenchKeyboardShortcuts,
  type WorkbenchShortcutCommandContext
} from './useWorkbenchKeyboardShortcuts'

type MaybeAsync = void | Promise<unknown>

type PaletteSources = Omit<
  PaletteSourcesInput,
  't' | 'tSettings' | 'shortcutBindings' | 'hasComposerDraft'
>

export type WorkbenchCommandPaletteRuntimeProps = {
  sources: PaletteSources
  shortcutContext: WorkbenchShortcutCommandContext
  actions: {
    routes: Record<AppRoute, () => MaybeAsync>
    openSettings: (section?: SettingsRouteSection) => MaybeAsync
    openThread: (threadId: string) => MaybeAsync
    selectWorkspaceRoot: (root: string) => MaybeAsync
    selectExtension: (entry: ExtensionRightRailViewEntry) => boolean
    openCode: () => MaybeAsync
    setInput: (text: string) => void
    setError: (message: string | null) => void
    setComposerModel: (modelId: string, providerId?: string) => void
    archiveThread: (threadId: string, archived: boolean) => MaybeAsync
    pinThread: (threadId: string, pinned: boolean) => MaybeAsync
  }
}

export function openWorkbenchCommandPalette(): void {
  useCommandPaletteStore.getState().openPalette()
}

function focusComposer(): void {
  window.dispatchEvent(new CustomEvent(COMPOSER_FOCUS_REQUEST_EVENT))
}

export function WorkbenchCommandPaletteRuntime({
  sources,
  shortcutContext,
  actions
}: WorkbenchCommandPaletteRuntimeProps): ReactElement {
  // Draft-dependent flags are derived here so the shell never re-renders on keystrokes.
  const hasComposerDraft = useComposerDraftStore((state) => state.text.trim().length > 0)
  const preview = useProjectPreview()
  const activeThreadId = preview ? null : sources.activeThreadId
  const slashMenuOpen = useComposerDraftStore((state) => !preview && getSlashQuery(state.text) !== null)
  const { t } = useTranslation('common')
  const { t: tSettings } = useTranslation('settings')
  const keyboardShortcuts = useKeyboardShortcutSettings()
  const shortcutPlatform = typeof window === 'undefined' ? undefined : window.kunGui?.platform
  const shortcutBindings = useMemo(
    () => resolveKeyboardShortcutBindings(keyboardShortcuts, shortcutPlatform),
    [keyboardShortcuts, shortcutPlatform]
  )
  const openPalette = useCommandPaletteStore((state) => state.openPalette)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)

  // Surface-specific commands attach here so both the keydown path and the
  // palette's 'shortcut-command' rows behave identically.
  const effectiveShortcutContext: WorkbenchShortcutCommandContext = useMemo(
    () => ({
      ...shortcutContext,
      setComposerMode: mode => {
        if (!preview && canTargetWorkbenchThread(activeThreadId)) shortcutContext.setComposerMode(mode)
      },
      handleGuiPlanCommand: () => {
        if (!preview && canTargetWorkbenchThread(activeThreadId)) return shortcutContext.handleGuiPlanCommand()
      },
      openFindInChat: sources.route === 'chat' && activeThreadId
        ? () => { if (canTargetWorkbenchThread(activeThreadId)) openChatFind(activeThreadId) }
        : undefined,
      openKeyboardShortcuts: () => setShortcutsOpen(true)
    }),
    [shortcutContext, sources.route, activeThreadId, preview]
  )

  useWorkbenchKeyboardShortcuts({
    ...effectiveShortcutContext,
    slashMenuOpen,
    openCommandPalette: openPalette,
    keyboardShortcutBindings: shortcutBindings
  })

  useRecentThreadShortcut(
    sources,
    actions.openThread,
    Boolean(preview) || shortcutsOpen || slashMenuOpen || !!shortcutContext.navigationLocked
  )

  const commandPalette = useWorkbenchCommandPalette({
    ...sources,
    activeThreadId,
    readOnlyPreview: Boolean(preview),
    t,
    tSettings,
    shortcutBindings,
    hasComposerDraft,
    handlers: {
      route: (target) => { void actions.routes[target]() },
      settings: (section) => { void actions.openSettings(section) },
      thread: (threadId) => { selectProjectPreview(); void actions.openThread(threadId) },
      workspace: (root) => { void actions.selectWorkspaceRoot(root) },
      'shortcut-command': (commandId) => {
        runWorkbenchShortcutCommand(commandId, effectiveShortcutContext)
      },
      'slash-command': (_commandId, insertText) => {
        if (preview || !canTargetWorkbenchThread(activeThreadId)) return
        const draft = readComposerDraft().trim()
        const takesArgument = insertText.endsWith(' ')
        if (draft && !takesArgument) {
          actions.setError(t('paletteComposerBusy'))
          return
        }
        actions.setInput(draft && takesArgument ? insertText + draft : insertText)
        if (sources.route === 'chat') focusComposer()
        else {
          void actions.openCode()
          window.setTimeout(focusComposer, 0)
        }
      },
      'extension-view': (entryId) => {
        const entry = sources.extensionRightRailItems.find((candidate) => candidate.id === entryId)
        return entry ? actions.selectExtension(entry) : false
      },
      compose: (text) => {
        if (preview || !canTargetWorkbenchThread(activeThreadId)) return
        actions.setInput(text)
        if (sources.route === 'chat') focusComposer()
        else {
          void actions.openCode()
          window.setTimeout(focusComposer, 0)
        }
      },
      'select-model': (model, providerId) => {
        if (!preview && canTargetWorkbenchThread(activeThreadId)) actions.setComposerModel(model, providerId)
      },
      'thread-action': (action, threadId) => {
        if (activeThreadId !== threadId || !canTargetWorkbenchThread(threadId)) return
        if (action === 'archive') void actions.archiveThread(threadId, true)
        else void actions.pinThread(threadId, action === 'pin')
      },
      unavailable: () => actions.setError(t('paletteTargetUnavailable'))
    }
  })

  return (
    <>
      {commandPalette.open ? (
        <CommandPaletteOverlay
          query={commandPalette.query}
          matchTerm={commandPalette.matchTerm}
          scope={commandPalette.scope}
          scopeLabel={commandPalette.scopeLabel}
          groups={commandPalette.groups}
          results={commandPalette.results}
          contentSearchPending={commandPalette.contentSearchPending}
          sourceLabel={commandPalette.sourceLabelFor}
          onQueryChange={commandPalette.setQuery}
          onActivate={commandPalette.activate}
          onClose={commandPalette.close}
        />
      ) : null}
      <KeyboardShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </>
  )
}
