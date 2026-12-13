import { browserStorage, type BrowserStorageLike } from './browser-storage'

export const THREAD_RIGHT_PANEL_EXPANSION_KEY =
  'kun.layout.codeRightPanelExpansionByThread.v1'
export const MAX_THREAD_RIGHT_PANEL_EXPANSION_ENTRIES = 500

export type ThreadWhiteboardTab = 'open' | 'active'

export type ThreadRightPanelExpansionRegistry = {
  version: 1
  threads: Record<string, boolean>
  whiteboardTabs?: Record<string, ThreadWhiteboardTab>
}

export function emptyThreadRightPanelExpansionRegistry(): ThreadRightPanelExpansionRegistry {
  return { version: 1, threads: {} }
}

function normalizeThreadId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function trimThreadEntries(
  threads: ThreadRightPanelExpansionRegistry['threads']
): ThreadRightPanelExpansionRegistry['threads'] {
  return Object.fromEntries(
    Object.entries(threads).slice(-MAX_THREAD_RIGHT_PANEL_EXPANSION_ENTRIES)
  )
}

export function normalizeThreadRightPanelExpansionRegistry(
  value: unknown
): ThreadRightPanelExpansionRegistry {
  if (!value || typeof value !== 'object') return emptyThreadRightPanelExpansionRegistry()
  const source = value as { version?: unknown; threads?: unknown; whiteboardTabs?: unknown }
  if (source.version !== 1 || !source.threads || typeof source.threads !== 'object') {
    return emptyThreadRightPanelExpansionRegistry()
  }

  const threads: Record<string, boolean> = {}
  for (const [key, expanded] of Object.entries(source.threads as Record<string, unknown>)) {
    const threadId = normalizeThreadId(key)
    if (!threadId || typeof expanded !== 'boolean') continue
    delete threads[threadId]
    threads[threadId] = expanded
  }
  const retainedThreads = trimThreadEntries(threads)
  const whiteboardEntries = source.whiteboardTabs && typeof source.whiteboardTabs === 'object'
    ? Object.entries(source.whiteboardTabs)
    : []
  const whiteboardTabs: Record<string, ThreadWhiteboardTab> = {}
  for (const [key, tab] of whiteboardEntries) {
    const id = normalizeThreadId(key)
    if (Object.hasOwn(retainedThreads, id) && (tab === 'open' || tab === 'active')) {
      whiteboardTabs[id] = tab
    }
  }
  return {
    version: 1,
    threads: retainedThreads,
    ...(Object.keys(whiteboardTabs).length ? { whiteboardTabs } : {})
  }
}

export function readThreadRightPanelExpansionRegistry(
  storage: BrowserStorageLike | null = browserStorage()
): ThreadRightPanelExpansionRegistry {
  if (!storage) return emptyThreadRightPanelExpansionRegistry()
  try {
    const raw = storage.getItem(THREAD_RIGHT_PANEL_EXPANSION_KEY)
    return normalizeThreadRightPanelExpansionRegistry(raw ? JSON.parse(raw) : null)
  } catch {
    return emptyThreadRightPanelExpansionRegistry()
  }
}

export function saveThreadRightPanelExpansionRegistry(
  registry: ThreadRightPanelExpansionRegistry,
  storage: BrowserStorageLike | null = browserStorage()
): void {
  if (!storage) return
  try {
    storage.setItem(
      THREAD_RIGHT_PANEL_EXPANSION_KEY,
      JSON.stringify(normalizeThreadRightPanelExpansionRegistry(registry))
    )
  } catch {
    /* ignore storage failures */
  }
}

export function threadRightPanelExpanded(
  threadId: string | null | undefined,
  registry: ThreadRightPanelExpansionRegistry = readThreadRightPanelExpansionRegistry()
): boolean {
  const id = normalizeThreadId(threadId)
  return id ? registry.threads[id] === true : false
}

export function rememberThreadRightPanelExpansion(
  threadId: string,
  expanded: boolean,
  registry: ThreadRightPanelExpansionRegistry = readThreadRightPanelExpansionRegistry(),
  whiteboardTab?: ThreadWhiteboardTab | null
): ThreadRightPanelExpansionRegistry {
  const id = normalizeThreadId(threadId)
  if (!id) return normalizeThreadRightPanelExpansionRegistry(registry)
  const threads = { ...registry.threads }
  delete threads[id]
  threads[id] = expanded
  const whiteboardTabs = { ...registry.whiteboardTabs }
  if (whiteboardTab === null) delete whiteboardTabs[id]
  else if (whiteboardTab) whiteboardTabs[id] = whiteboardTab
  return normalizeThreadRightPanelExpansionRegistry({ version: 1, threads, whiteboardTabs })
}

export function forgetThreadRightPanelExpansion(
  threadId: string,
  registry: ThreadRightPanelExpansionRegistry = readThreadRightPanelExpansionRegistry()
): ThreadRightPanelExpansionRegistry {
  const id = normalizeThreadId(threadId)
  if (!id || !(id in registry.threads)) {
    return normalizeThreadRightPanelExpansionRegistry(registry)
  }
  const threads = { ...registry.threads }
  delete threads[id]
  return normalizeThreadRightPanelExpansionRegistry({ ...registry, threads })
}

export function forgetStoredThreadRightPanelExpansion(
  threadId: string,
  storage: BrowserStorageLike | null = browserStorage()
): void {
  if (!storage) return
  saveThreadRightPanelExpansionRegistry(
    forgetThreadRightPanelExpansion(threadId, readThreadRightPanelExpansionRegistry(storage)),
    storage
  )
}
