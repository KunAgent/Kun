import {
  FolderCode,
  Puzzle,
  RefreshCw,
  Sparkles
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { LocalProviderExtensionCandidate } from '@shared/extension-ipc'
import {
  extensionWorkbenchClient,
  type ExtensionHostDiagnostic,
  type ExtensionManagementEntry,
  type ExtensionManagementVersion,
  type ExtensionProviderCatalogEntry
} from '../extensions/extension-workbench-client'
import { bindingReady } from '../extensions/ExtensionAccountFeedback'
import { errorDetail, localErrorMessage, localProviderStatus, needsReview } from './settings-section-providers-local-extensions-status'
import { boundedPlainText } from '../extensions/safe-text'
import { launchLocalProviderChat } from '../lib/launch-local-provider-chat'
import { useChatStore } from '../store/chat-store'
import { ProviderBadge, ProviderListGroup } from './settings-section-providers-controls'

export { LocalExtensionProviderDetailPanel } from './settings-section-providers-local-extensions-detail'

export type InstalledLocalProviderExtension = {
  key: string
  entry: ExtensionManagementEntry
  version: ExtensionManagementVersion
  diagnostic?: ExtensionHostDiagnostic
  catalogEntries: ExtensionProviderCatalogEntry[]
  displayName: string
  modelCount: number
  registration?: { ready: boolean; error?: string }
  actionError?: string
  hasValidBinding: boolean
  enabled: boolean
  relativeDirectory?: string
}

export type LocalProviderSelection =
  | { kind: 'installed'; item: InstalledLocalProviderExtension }
  | { kind: 'candidate'; item: LocalProviderExtensionCandidate }

export function installedExtensionKey(extensionId: string): string {
  return `ext:${extensionId}`
}

export function candidateExtensionKey(path: string): string {
  return `candidate:${path}`
}

export function activeVersionForEntry(
  entry: ExtensionManagementEntry
): ExtensionManagementVersion | undefined {
  if (entry.useDevelopment && entry.development) return entry.development
  if (entry.selectedVersion) {
    return entry.versions.find((version) => version.version === entry.selectedVersion) ?? entry.versions[0]
  }
  return entry.development ?? entry.versions[0]
}

export function relativeLocalProviderDir(sourcePath: string | undefined): string | undefined {
  if (!sourcePath) return undefined
  const normalized = sourcePath.replace(/\\/g, '/').replace(/\/+$/, '')
  const marker = '/local-providers/'
  const idx = normalized.toLowerCase().lastIndexOf(marker)
  if (idx < 0) return undefined
  const tail = normalized.slice(idx + 1)
  return tail.split('/').length === 2 ? tail : undefined
}

export function filterLocalProviderLists(
  state: Pick<LocalProviderExtensionsState, 'installed' | 'pendingCandidates'>,
  query: string
): {
  installed: InstalledLocalProviderExtension[]
  candidates: LocalProviderExtensionCandidate[]
} {
  const normalizedQuery = query.trim().toLowerCase()
  const installed = state.installed.filter((item) => {
    if (!normalizedQuery) return true
    return (
      item.displayName.toLowerCase().includes(normalizedQuery) ||
      item.entry.id.toLowerCase().includes(normalizedQuery)
    )
  })
  const candidates = state.pendingCandidates.filter((item) => {
    if (!normalizedQuery) return true
    return (
      item.displayName.toLowerCase().includes(normalizedQuery) ||
      item.directoryName.toLowerCase().includes(normalizedQuery) ||
      (item.extensionId?.toLowerCase().includes(normalizedQuery) ?? false)
    )
  })
  return { installed, candidates }
}

export function hasMatchingLocalProviders(
  state: Pick<LocalProviderExtensionsState, 'supported' | 'installed' | 'pendingCandidates'>,
  query: string
): boolean {
  if (!state.supported) return false
  const { installed, candidates } = filterLocalProviderLists(state, query)
  return installed.length > 0 || candidates.length > 0
}

export function useLocalProviderExtensions({
  zh,
  selectedKey,
  onSelectKey
}: {
  zh: boolean
  selectedKey: string | null
  onSelectKey: (key: string | null) => void
}) {
  const workspaceRoot = useChatStore((state) => state.workspaceRoot)
  const [entries, setEntries] = useState<ExtensionManagementEntry[]>([])
  const [diagnostics, setDiagnostics] = useState<Record<string, ExtensionHostDiagnostic>>({})
  const [catalogEntries, setCatalogEntries] = useState<ExtensionProviderCatalogEntry[]>([])
  const [candidates, setCandidates] = useState<LocalProviderExtensionCandidate[]>([])
  const [candidatesRoot, setCandidatesRoot] = useState('')
  const [loading, setLoading] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const sequence = useRef(0)
  const [registration, setRegistration] = useState<{ key: string; ready: boolean; error?: string }>()
  const [notice, setNotice] = useState<{ tone: 'error'; message: string; detail: string; key?: string } | null>(null)
  const [pendingReviews, setPendingReviews] = useState<Record<string, string>>({})
  const [refreshError, setRefreshError] = useState<string>()
  const copy = useCallback((chinese: string, english: string) => (zh ? chinese : english), [zh])

  const supported = typeof window !== 'undefined' && typeof window.kunGui?.extensionList === 'function'

  const refresh = useCallback(async (): Promise<void> => {
    if (!supported) return
    const request = ++sequence.current
    setLoading(true)
    try {
      const [managed, catalogList, candidateList] = await Promise.all([
        extensionWorkbenchClient.listExtensions(workspaceRoot || undefined),
        extensionWorkbenchClient.listModelProviders(workspaceRoot || undefined),
        extensionWorkbenchClient.listLocalProviderCandidates().catch(() => ({ rootDirectory: '', candidates: [] }))
      ])
      // Listing providers triggers activation. Read the resulting host state, not the previous one.
      if (request !== sequence.current) return
      const diagList = await extensionWorkbenchClient.listDiagnostics()
      if (request !== sequence.current) return
      setRefreshError(undefined)
      setEntries(managed)
      const diagMap: Record<string, ExtensionHostDiagnostic> = {}
      for (const item of diagList) diagMap[item.extensionId] = item.host
      setDiagnostics(diagMap)
      setCatalogEntries(catalogList)
      setCandidates(candidateList.candidates)
      setCandidatesRoot(candidateList.rootDirectory)
    } catch (error) {
      if (request === sequence.current) setRefreshError(errorDetail(error))
    } finally {
      if (request === sequence.current) setLoading(false)
    }
  }, [supported, workspaceRoot])

  useEffect(() => {
    if (!supported) return
    setPendingReviews({})
    setEntries([])
    setRegistration(undefined)
    setNotice(null)
    void refresh()
    const onChanged = (): void => {
      void refresh()
    }
    window.addEventListener('kun:extensions-changed', onChanged)
    window.addEventListener('focus', onChanged)
    return () => {
      sequence.current++
      window.removeEventListener('kun:extensions-changed', onChanged)
      window.removeEventListener('focus', onChanged)
    }
  }, [refresh, supported])

  const installed = useMemo<InstalledLocalProviderExtension[]>(() => {
    return entries.flatMap((entry) => {
      const version = activeVersionForEntry(entry)
      if (!version || (version.modelProviders?.length ?? 0) === 0) return []
      const ownedCatalog = catalogEntries.filter((item) => item.extensionId === entry.id && item.extensionVersion === version.version)
      const firstProvider = version.modelProviders?.[0]
      const displayName =
        version.displayName?.trim() ||
        firstProvider?.displayName?.trim() ||
        entry.id
      const modelCount = ownedCatalog.length > 0
        ? ownedCatalog.reduce((sum, item) => sum + item.models.length, 0)
        : (version.modelProviders ?? []).reduce((sum, item) => sum + item.models.length, 0)
      const enabled = entry.effectiveEnabled ?? entry.effectiveWorkspaceEnabled ?? entry.globallyEnabled
      const hasValidBinding = ownedCatalog.some(bindingReady)
      return [{
        key: installedExtensionKey(entry.id),
        entry,
        version,
        diagnostic: diagnostics[entry.id],
        registration: registration?.key === installedExtensionKey(entry.id) ? registration : undefined,
        actionError: pendingReviews[entry.id] || refreshError || (notice?.key === installedExtensionKey(entry.id) ? notice.detail : undefined),
        catalogEntries: ownedCatalog,
        displayName,
        modelCount,
        hasValidBinding,
        enabled,
        relativeDirectory: relativeLocalProviderDir(version.path)
      }]
    }).sort((left, right) => left.displayName.localeCompare(right.displayName))
  }, [catalogEntries, diagnostics, entries, notice, pendingReviews, refreshError, registration])

  const pendingCandidates = useMemo<LocalProviderExtensionCandidate[]>(() => {
    const installedIds = new Set(installed.map((item) => item.entry.id))
    const installedPaths = new Set(
      installed.map((item) => item.version.path?.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()).filter(Boolean)
    )
    return candidates.filter((candidate) => {
      if (candidate.extensionId && installedIds.has(candidate.extensionId)) return false
      const normalizedPath = candidate.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
      if (installedPaths.has(normalizedPath)) return false
      return true
    })
  }, [candidates, installed])

  const selected = useMemo<LocalProviderSelection | null>(() => {
    if (!selectedKey) return null
    const foundInstalled = installed.find((item) => item.key === selectedKey)
    if (foundInstalled) return { kind: 'installed', item: foundInstalled }
    const foundCandidate = pendingCandidates.find((item) => candidateExtensionKey(item.path) === selectedKey)
    if (foundCandidate) return { kind: 'candidate', item: foundCandidate }
    return null
  }, [installed, pendingCandidates, selectedKey])

  const syncComposerModels = useCallback((): void => {
    void useChatStore.getState().loadComposerModels().catch(() => undefined)
  }, [])

  const runAction = useCallback(async (
    key: string,
    operation: () => Promise<void>,
    targetKey?: string
  ): Promise<boolean> => {
    setBusyKey(key)
    setNotice(null)
    try {
      await operation()
      if (key.startsWith('review:') || key.startsWith('uninstall:')) {
        setPendingReviews((current) => {
          const next = { ...current }
          delete next[key.slice(key.indexOf(':') + 1)]
          return next
        })
      }
      await refresh()
      syncComposerModels()
      setRegistration(undefined)
      return true
    } catch (error) {
      const detail = errorDetail(error)
      if (targetKey && needsReview(detail)) {
        setPendingReviews((current) => ({ ...current, [targetKey.slice(4)]: detail }))
      }
      setNotice({ tone: 'error', message: localErrorMessage(detail, copy), detail, key: targetKey })
      await refresh()
      return false
    } finally {
      setBusyKey(null)
    }
  }, [copy, refresh, syncComposerModels])

  const openCreateInChat = useCallback(async (): Promise<void> => {
    await launchLocalProviderChat({ zh, mode: 'create' })
  }, [zh])

  const openEditInChat = useCallback(async (target: {
    extensionId?: string
    displayName: string
    relativeDirectory?: string
  }): Promise<void> => {
    await launchLocalProviderChat({
      zh,
      mode: 'edit',
      extensionId: target.extensionId,
      extensionDisplayName: target.displayName,
      relativeDirectory: target.relativeDirectory
    })
  }, [zh])

  const openTroubleshootInChat = useCallback(async (target: {
    extensionId?: string
    displayName: string
    relativeDirectory?: string
    diagnosticError?: string
  }): Promise<void> => {
    await launchLocalProviderChat({
      zh,
      mode: 'troubleshoot',
      extensionId: target.extensionId,
      extensionDisplayName: target.displayName,
      relativeDirectory: target.relativeDirectory,
      diagnosticError: target.diagnosticError
    })
  }, [zh])

  const openDirectory = useCallback(async (path: string): Promise<void> => {
    setNotice(null)
    try {
      const result = await extensionWorkbenchClient.openLocalProviderDirectory(path)
      if (!result.ok) throw new Error(result.error)
    } catch (error) {
      setNotice({ tone: 'error', message: copy('无法打开本地扩展目录。', 'Could not open local extension directory.'), detail: errorDetail(error) })
    }
  }, [copy])

  const installFromDirectory = useCallback(async (
    path: string,
    expectedExtensionId?: string
  ): Promise<void> => {
    if (!workspaceRoot) return
    const ok = await runAction(
      `install:${path}`,
      () => extensionWorkbenchClient.install({ source: 'development', path, workspaceRoot })
    )
    if (ok && expectedExtensionId) {
      onSelectKey(installedExtensionKey(expectedExtensionId))
    }
  }, [onSelectKey, runAction, workspaceRoot])

  const pickAndInstallDirectory = useCallback(async (): Promise<void> => {
    if (!supported) return
    const path = await extensionWorkbenchClient.pickDevelopmentDirectory()
    if (!path) return
    await installFromDirectory(path)
  }, [installFromDirectory, supported])

  const toggleEnabled = useCallback(async (item: InstalledLocalProviderExtension): Promise<void> => {
    if (!workspaceRoot) return
    await runAction(
      `enable:${item.entry.id}`,
      () => extensionWorkbenchClient.setEnabled(item.entry.id, !item.enabled, workspaceRoot),
      item.key
    )
  }, [runAction, workspaceRoot])

  const reloadExtension = useCallback(async (extensionId: string): Promise<void> => {
    if (!workspaceRoot) return
    await runAction(
      `reload:${extensionId}`,
      () => extensionWorkbenchClient.reload(extensionId, workspaceRoot),
      installedExtensionKey(extensionId)
    )
  }, [runAction, workspaceRoot])

  const reviewPermissions = useCallback(async (id: string): Promise<void> => {
    if (!workspaceRoot) return
    await runAction(`review:${id}`, () => extensionWorkbenchClient.reviewPermissions(id, workspaceRoot), installedExtensionKey(id))
  }, [runAction, workspaceRoot])

  const applyPermissions = useCallback(async (
    item: InstalledLocalProviderExtension,
    permissions: string[]
  ): Promise<boolean> => {
    if (!workspaceRoot) return false
    return runAction(
      `perms:${item.entry.id}`,
      () => extensionWorkbenchClient.setPermissions(item.entry.id, item.version.version, permissions, workspaceRoot)
    )
  }, [runAction, workspaceRoot])

  const uninstallExtension = useCallback(async (item: InstalledLocalProviderExtension): Promise<void> => {
    const ok = await runAction(
      `uninstall:${item.entry.id}`,
      () => extensionWorkbenchClient.uninstall(item.entry.id)
    )
    if (ok && selectedKey === item.key) {
      onSelectKey(null)
    }
  }, [onSelectKey, runAction, selectedKey])

  return {
    supported,
    workspaceRoot,
    installed,
    pendingCandidates,
    candidatesRoot,
    selected,
    loading,
    busyKey,
    notice: refreshError ? { tone: 'error' as const, message: copy('无法刷新扩展状态。', 'Could not refresh extension status.'), detail: refreshError } : notice?.key && notice.key !== selectedKey ? null : notice,
    setRegistration,
    reviewPermissions,
    retryActivation: async (key: string): Promise<void> => {
      setBusyKey(key)
      setNotice(null)
      try {
        await refresh()
        setRegistration(undefined)
        syncComposerModels()
      } finally {
        setBusyKey(null)
      }
    },
    copy,
    refresh,
    syncComposerModels,
    openCreateInChat,
    openEditInChat,
    openTroubleshootInChat,
    openDirectory,
    installFromDirectory,
    pickAndInstallDirectory,
    toggleEnabled,
    reloadExtension,
    applyPermissions,
    uninstallExtension
  }
}

export type LocalProviderExtensionsState = ReturnType<typeof useLocalProviderExtensions>

export function LocalExtensionSidebarGroup({
  state,
  query,
  selectedKey,
  onSelectKey,
  t
}: {
  state: LocalProviderExtensionsState
  query: string
  selectedKey: string | null
  onSelectKey: (key: string) => void
  t: (key: string, options?: Record<string, unknown>) => string
}): ReactElement | null {
  if (!state.supported) return null
  const normalizedQuery = query.trim().toLowerCase()
  const { installed: filteredInstalled, candidates: filteredCandidates } = filterLocalProviderLists(state, query)
  const totalCount = filteredInstalled.length + filteredCandidates.length

  if (normalizedQuery && totalCount === 0) return null

  return (
    <ProviderListGroup
      label={t('modelProviderGroupLocalExtensions', { defaultValue: state.copy('本地扩展', 'Local extensions') })}
      count={totalCount}
    >
      {!state.selected && state.notice ? <p role="alert" className="text-xs text-red-600">{state.notice.message}</p> : null}
      {!normalizedQuery && totalCount === 0 && !state.notice ? (
        <div
          data-testid="local-provider-sidebar-empty"
          className="rounded-xl border border-dashed border-ds-border bg-ds-card/45 px-3 py-3 text-left"
        >
          <div className="text-[12px] font-medium text-ds-ink">
            {state.copy('还没有本地供应商', 'No local providers yet')}
          </div>
          <p className="mt-1 text-[11px] leading-4 text-ds-faint">
            {state.copy('用自然语言描述或粘贴接口说明，AI 在本机为你生成扩展包。', 'Describe a provider or paste API docs to scaffold a local extension on this machine.')}
          </p>
        </div>
      ) : null}
      {filteredInstalled.map((item) => {
        const active = selectedKey === item.key
        const { tone, label: statusLabel } = localProviderStatus(item, state.copy, state.busyKey)
        const statusTone = tone === 'success' ? 'accent' : tone
        return (
          <button
            key={item.key}
            type="button"
            data-testid={`local-provider-item-${item.entry.id}`}
            onClick={() => onSelectKey(item.key)}
            className={`group flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
              active
                ? 'border-accent/45 bg-accent/10 shadow-sm'
                : 'border-transparent bg-transparent hover:border-ds-border-muted hover:bg-ds-card/85'
            }`}
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-ds-border-muted bg-ds-main/60 text-accent">
              <Puzzle className="h-4 w-4" strokeWidth={1.9} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-ds-ink">
                {boundedPlainText(item.displayName, 128)}
              </span>
              <span className="mt-0.5 block truncate font-mono text-[11px] text-ds-faint">
                {boundedPlainText(item.entry.id, 128)}
              </span>
            </span>
            <ProviderBadge tone={statusTone}>{statusLabel}</ProviderBadge>
          </button>
        )
      })}
      {filteredCandidates.map((candidate) => {
        const key = candidateExtensionKey(candidate.path)
        const active = selectedKey === key
        return (
          <button
            key={key}
            type="button"
            data-testid={`local-provider-candidate-${candidate.directoryName}`}
            onClick={() => onSelectKey(key)}
            className={`group flex w-full items-center gap-2.5 rounded-xl border border-dashed px-3 py-2.5 text-left transition ${
              active
                ? 'border-accent/55 bg-accent/10 shadow-sm'
                : candidate.valid
                  ? 'border-amber-400/60 bg-amber-50/45 hover:bg-amber-50/75 dark:border-amber-700/60 dark:bg-amber-950/20 dark:hover:bg-amber-950/35'
                  : 'border-red-400/60 bg-red-50/45 hover:bg-red-50/75 dark:border-red-800/60 dark:bg-red-950/20 dark:hover:bg-red-950/35'
            }`}
          >
            <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-ds-border-muted bg-ds-main/60 ${
              candidate.valid ? 'text-amber-600 dark:text-amber-300' : 'text-red-600 dark:text-red-300'
            }`}>
              <FolderCode className="h-4 w-4" strokeWidth={1.9} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-ds-ink">
                {boundedPlainText(candidate.displayName, 128)}
              </span>
              <span className="mt-0.5 block truncate font-mono text-[11px] text-ds-faint">
                {boundedPlainText(candidate.relativeDirectory, 128)}
              </span>
            </span>
            <ProviderBadge tone={candidate.valid ? 'warning' : 'error'}>
              {candidate.valid ? state.copy('待安装', 'New') : state.copy('清单错误', 'Invalid')}
            </ProviderBadge>
          </button>
        )
      })}
      <div className="mt-1 flex items-center gap-1.5 px-0.5">
        <button
          type="button"
          data-testid="local-provider-ai-create-sidebar"
          onClick={() => void state.openCreateInChat()}
          className="inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border border-dashed border-accent/40 bg-accent/6 px-2.5 py-1.5 text-[11.5px] font-medium text-accent transition hover:bg-accent/12"
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" strokeWidth={1.9} />
          <span className="truncate">{state.copy('AI 对话接入', 'Add via Chat')}</span>
        </button>
        <button
          type="button"
          data-testid="local-provider-load-dir"
          disabled={state.busyKey !== null || !state.workspaceRoot}
          onClick={() => void state.pickAndInstallDirectory()}
          title={state.copy('手动选择本地扩展目录加载', 'Load an existing local extension directory')}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-ds-border bg-ds-card text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-45"
        >
          <FolderCode className="h-3.5 w-3.5" strokeWidth={1.9} />
        </button>
        <button
          type="button"
          disabled={state.loading}
          onClick={() => void state.refresh()}
          title={state.copy('刷新本地扩展列表', 'Refresh local extensions')}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-ds-border bg-ds-card text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-45"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${state.loading ? 'animate-spin' : ''}`} strokeWidth={1.9} />
        </button>
      </div>
    </ProviderListGroup>
  )
}
