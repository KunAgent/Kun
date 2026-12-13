import {
  resolveKunImageGenerationSettings,
  resolveKunRuntimeSettings,
  resolveWriteInlineCompletionApiKey
} from '@shared/app-settings'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { resetPaperWorkspaceContent, usePaperWorkspaceBootstrapStore } from '../paper/paper-workspace-bootstrap'
import { invalidatePaperLibraryIndex } from '../paper/paper-library-index'
import { mobileDocumentsWorkspaceRoot } from '../mobile/work/mobile-documents-workspace'
import { prepareActiveWriteFileForNavigation } from './write-workspace-file-action-helpers'
import type { WriteWorkspaceGet, WriteWorkspaceSet, WriteWorkspaceState } from './write-workspace-store-types'
import {
  compactWorkspaceRoots,
  normalizePath,
  normalizeWriteSettings,
  pathsEqual,
  withResolvedInlineCompletionSettings
} from './write-workspace-store-helpers'
import { legacyPaperLibraryMigration, withoutPaperLibrary } from './work-space-migration'

type WriteSettingsActions = Pick<
  WriteWorkspaceState,
  | 'loadWriteSettings'
  | 'selectWriteWorkspace'
  | 'addWriteWorkspace'
  | 'removeWriteWorkspace'
  | 'setInlineCompletionEnabled'
>

type WriteSettingsActionContext = {
  set: WriteWorkspaceSet
  get: WriteWorkspaceGet
}

function applyWriteSettingsState(
  set: WriteWorkspaceSet,
  settings: Awaited<ReturnType<typeof rendererRuntimeClient.getSettings>>
): ReturnType<typeof withResolvedInlineCompletionSettings> {
  const write = withResolvedInlineCompletionSettings(normalizeWriteSettings(settings.write), settings)
  const imageGeneration = resolveKunImageGenerationSettings(settings)
  const runtime = resolveKunRuntimeSettings(settings)
  set({
    defaultWorkspaceRoot: write.defaultWorkspaceRoot,
    workspaceRoots: write.workspaces,
    autoSaveEnabled: write.autoSaveEnabled,
    autoSaveDelayMs: write.autoSaveDelayMs,
    documentEditorV2: write.documentEditorV2,
    inlineCompletion: write.inlineCompletion,
    selectionAssist: write.selectionAssist,
    agentPresets: write.agentPresets,
    paperReading: write.paperReading,
    paperMode: write.paperMode,
    inlineCompletionApiReady: Boolean(resolveWriteInlineCompletionApiKey(settings).trim()),
    imageGenReady: Boolean(
      imageGeneration?.enabled &&
      imageGeneration.baseUrl.trim() &&
      imageGeneration.apiKey.trim() &&
      imageGeneration.model.trim()
    ),
    // Prototype generation rides the primary chat provider, not the image one.
    prototypeReady: Boolean(runtime.apiKey.trim() && runtime.model.trim()),
    settingsError: null
  })
  return write
}

export function createWriteSettingsActions({ set, get }: WriteSettingsActionContext): WriteSettingsActions {
  let settingsRequestGeneration = 0
  let inlineCompletionSettingsWrite: Promise<void> = Promise.resolve()
  let inlineCompletionSettingsRevision = 0
  let pendingInlineCompletionWrites = 0
  let confirmedInlineCompletionEnabled = true
  const nextSettingsRequest = (): number => {
    settingsRequestGeneration += 1
    return settingsRequestGeneration
  }
  const requestIsCurrent = (generation: number): boolean => generation === settingsRequestGeneration
  const applySettingsResponse = (
    settings: Awaited<ReturnType<typeof rendererRuntimeClient.getSettings>>,
    inlineRevisionAtRequest: number,
    inlineWritePendingAtRequest: boolean
  ): ReturnType<typeof withResolvedInlineCompletionSettings> => {
    const latestEnabled = get().inlineCompletion.enabled
    const write = applyWriteSettingsState(set, settings)
    if (
      inlineWritePendingAtRequest ||
      inlineRevisionAtRequest !== inlineCompletionSettingsRevision
    ) {
      set((state) => ({
        inlineCompletion: { ...state.inlineCompletion, enabled: latestEnabled }
      }))
    }
    return write
  }

  // A load requested while one is in flight must not be dropped: the paper
  // mode toggle writes settings and then reloads, and a sidebar-mount load
  // started a moment earlier would otherwise swallow the surface switch.
  // Every waiter shares one follow-up load that re-reads fresh settings.
  let inflightLoad: Promise<void> | null = null
  let queuedLoad: Promise<void> | null = null

  const runLoadWriteSettings = async (mobile = false): Promise<void> => {
    const generation = nextSettingsRequest()
    const inlineRevisionAtRequest = inlineCompletionSettingsRevision
    const inlineWritePendingAtRequest = pendingInlineCompletionWrites > 0
    set({ settingsLoading: true, settingsError: null })
    try {
      const previousPapersDir = get().paperReading.papersDir
      let settings = await rendererRuntimeClient.getSettings({ forceRefresh: true })
      if (!requestIsCurrent(generation)) return
      // Papers live inside every space now; a desktop that still carries the
      // old paper-mode surface folds its libraries into the space list once.
      if (!mobile) {
        const migration = legacyPaperLibraryMigration(settings.write)
        if (migration) {
          settings = await rendererRuntimeClient.setSettings({ write: migration })
          if (!requestIsCurrent(generation)) return
        }
      }
      const write = applySettingsResponse(
        settings,
        inlineRevisionAtRequest,
        inlineWritePendingAtRequest
      )
      // The Remote phone owns its Work/Papers navigation locally. Never
      // apply the host's persisted paper surface switch to that browser.
      if (mobile) {
        const root = mobileDocumentsWorkspaceRoot({
          workspaces: write.workspaces,
          activeWorkspaceRoot: write.activeWorkspaceRoot,
          defaultWorkspaceRoot: write.defaultWorkspaceRoot,
          paperModeEnabled: write.paperMode.enabled
        })
        await get().initializeWorkspace(root)
        if (requestIsCurrent(generation)) set({ settingsLoading: false })
        return
      }
      const surfaceChanged = get().workSurface !== 'docs'
      const previousRoot = get().workspaceRoot
      const root = write.activeWorkspaceRoot
      const rootChanged = normalizePath(previousRoot) !== normalizePath(root)
      const navigationPrepared = Boolean((surfaceChanged || rootChanged) && previousRoot)
      if (navigationPrepared) {
        // Settle the outgoing space before re-rooting: if the user keeps
        // unsaved edits, stay put and point the setting back at it.
        const canLeave = await prepareActiveWriteFileForNavigation(get, previousRoot)
        if (!requestIsCurrent(generation)) return
        if (!canLeave) {
          const rolledBack = await rendererRuntimeClient.setSettings({
            write: { activeWorkspaceRoot: normalizePath(previousRoot) }
          })
          if (!requestIsCurrent(generation)) return
          applySettingsResponse(rolledBack, inlineRevisionAtRequest, inlineWritePendingAtRequest)
          set({ settingsLoading: false })
          return
        }
      }
      if (surfaceChanged) get().setWorkSurface('docs')
      const paperDirectoryChanged = previousPapersDir !== write.paperReading.papersDir
      if (paperDirectoryChanged) invalidatePaperLibraryIndex()
      if (surfaceChanged || rootChanged || paperDirectoryChanged) {
        if (previousRoot) invalidatePaperLibraryIndex(previousRoot)
        resetPaperWorkspaceContent()
        get().setPaperResearch({ sessionId: null })
      }
      await get().initializeWorkspace(root, {
        force: surfaceChanged,
        ...(navigationPrepared ? { navigationPrepared: true } : {})
      })
      if (!requestIsCurrent(generation)) return
      usePaperWorkspaceBootstrapStore.setState({ status: 'ready', error: null })
      set({ settingsLoading: false })
    } catch (error) {
      if (!requestIsCurrent(generation)) return
      const message = error instanceof Error ? error.message : String(error)
      set({ settingsLoading: false, settingsError: message })
    }
  }

  /** Mount a space (registering it when new); every space is a docs root. */
  const activateWorkspace = async (workspaceRoot: string): Promise<void> => {
    const normalized = normalizePath(workspaceRoot)
    if (!normalized) return
    const generation = nextSettingsRequest()
    const inlineRevisionAtRequest = inlineCompletionSettingsRevision
    const inlineWritePendingAtRequest = pendingInlineCompletionWrites > 0
    const previousRoot = get().workspaceRoot
    const rootChanged = normalizePath(previousRoot) !== normalized
    if (rootChanged && previousRoot) {
      const canLeave = await prepareActiveWriteFileForNavigation(get, previousRoot)
      if (!requestIsCurrent(generation) || !canLeave) return
    }
    const roots = compactWorkspaceRoots([normalized, ...get().workspaceRoots])
    set({ workspaceRoots: roots, settingsLoading: false })
    try {
      const settings = await rendererRuntimeClient.setSettings({
        write: { activeWorkspaceRoot: normalized, workspaces: roots }
      })
      if (!requestIsCurrent(generation)) return
      const write = applySettingsResponse(
        settings,
        inlineRevisionAtRequest,
        inlineWritePendingAtRequest
      )
      if (normalizePath(get().workspaceRoot) !== normalizePath(write.activeWorkspaceRoot)) {
        resetPaperWorkspaceContent()
        get().setPaperResearch({ sessionId: null })
      }
      await get().initializeWorkspace(write.activeWorkspaceRoot, { navigationPrepared: rootChanged })
    } catch (error) {
      if (!requestIsCurrent(generation)) return
      set({ settingsError: error instanceof Error ? error.message : String(error) })
    }
  }

  return {
    loadWriteSettings: (options) => {
      if (inflightLoad) {
        queuedLoad ??= inflightLoad.then(() => {
          queuedLoad = null
          return get().loadWriteSettings(options)
        })
        return queuedLoad
      }
      inflightLoad = runLoadWriteSettings(options?.mobile === true).finally(() => {
        inflightLoad = null
      })
      return inflightLoad
    },

    setInlineCompletionEnabled: async (enabled) => {
      const currentEnabled = get().inlineCompletion.enabled
      if (currentEnabled === enabled) return
      if (pendingInlineCompletionWrites === 0) {
        confirmedInlineCompletionEnabled = currentEnabled
      }
      pendingInlineCompletionWrites += 1
      const revision = ++inlineCompletionSettingsRevision
      set((state) => ({
        inlineCompletion: { ...state.inlineCompletion, enabled },
        settingsError: null
      }))

      const write = inlineCompletionSettingsWrite.then(async () => {
        await rendererRuntimeClient.setSettings({
          write: { inlineCompletion: { enabled } }
        })
        confirmedInlineCompletionEnabled = enabled
      })
      inlineCompletionSettingsWrite = write.catch(() => undefined)

      try {
        await write
        if (revision === inlineCompletionSettingsRevision) {
          set({ settingsError: null })
        }
      } catch (error) {
        if (revision === inlineCompletionSettingsRevision) {
          set((state) => ({
            inlineCompletion: {
              ...state.inlineCompletion,
              enabled: confirmedInlineCompletionEnabled
            },
            settingsError: error instanceof Error ? error.message : String(error)
          }))
        }
      } finally {
        pendingInlineCompletionWrites = Math.max(0, pendingInlineCompletionWrites - 1)
      }
    },

    selectWriteWorkspace: (workspaceRoot) => activateWorkspace(workspaceRoot),

    addWriteWorkspace: (workspaceRoot) => activateWorkspace(workspaceRoot),

    removeWriteWorkspace: async (workspaceRoot) => {
      const normalized = normalizePath(workspaceRoot)
      if (!normalized) return
      const generation = nextSettingsRequest()
      const inlineRevisionAtRequest = inlineCompletionSettingsRevision
      const inlineWritePendingAtRequest = pendingInlineCompletionWrites > 0
      set({ settingsLoading: false })
      const state = get()
      const fallback = state.defaultWorkspaceRoot ||
        state.workspaceRoots.find((item) => !pathsEqual(item, normalized)) ||
        state.workspaceRoot
      const roots = compactWorkspaceRoots([
        fallback,
        ...state.workspaceRoots.filter((item) => !pathsEqual(item, normalized))
      ])
      const activeWorkspaceRoot = pathsEqual(state.workspaceRoot, normalized)
        ? fallback
        : state.workspaceRoot
      try {
        // A former paper library leaves the library list too, or the
        // migration on the next load would bring it straight back.
        const paperMode = withoutPaperLibrary(state.paperMode, normalized)
        const settings = await rendererRuntimeClient.setSettings({
          write: {
            activeWorkspaceRoot,
            workspaces: roots,
            ...(paperMode ? { paperMode } : {})
          }
        })
        if (!requestIsCurrent(generation)) return
        const write = applySettingsResponse(
          settings,
          inlineRevisionAtRequest,
          inlineWritePendingAtRequest
        )
        if (pathsEqual(get().workspaceRoot, normalized)) {
          await get().initializeWorkspace(write.activeWorkspaceRoot)
        }
      } catch (error) {
        if (!requestIsCurrent(generation)) return
        set({ settingsError: error instanceof Error ? error.message : String(error) })
      }
    }
  }
}
