import {
  DEFAULT_KUN_MODEL,
  DEFAULT_WRITE_AUTOSAVE_DELAY_MS,
  DEFAULT_WRITE_INLINE_COMPLETION_DEBOUNCE_MS,
  DEFAULT_WRITE_INLINE_COMPLETION_MAX_TOKENS,
  DEFAULT_WRITE_INLINE_COMPLETION_MIN_ACCEPT_SCORE,
  DEFAULT_WRITE_INLINE_COMPLETION_MODEL,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_DEBOUNCE_MS,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_MAX_TOKENS,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_MIN_ACCEPT_SCORE,
  DEFAULT_WRITE_WORKSPACE_ROOT,
  MAX_WRITE_AUTOSAVE_DELAY_MS,
  MIN_WRITE_AUTOSAVE_DELAY_MS,
  normalizeWriteAgentPresets,
  normalizeWriteInlineCompletionModel,
  normalizeWritePaperModeSettings,
  normalizeWritePaperReadingSettings,
  normalizeWriteSelectionAssistSettings,
  resolveWriteInlineCompletionApiKey,
  resolveWriteInlineCompletionBaseUrl,
  resolveWriteInlineCompletionModel,
  type AppSettingsV1,
  type WriteAgentPresetV1,
  type WriteInlineCompletionSettingsV1,
  type WritePaperModeSettingsV1,
  type WritePaperReadingSettingsV1,
  type WriteSelectionAssistSettingsV1,
  type WriteSettingsV1
} from '@shared/app-settings'
import type { WorkspaceEntry } from '@shared/workspace-file'
import { isWriteWorkspaceEntry } from '@shared/write-text-file'
import i18n from '../i18n'
import type { WriteEditorSelectionState } from '../components/write/WriteMarkdownEditor'
import {
  readBrowserStorageItem,
  removeBrowserStorageItem,
  writeBrowserStorageItem
} from '../lib/browser-storage'
import type { WritePreviewMode, WriteWorkspaceState } from './write-workspace-store-types'
import { normalizeWriteViewMode } from './write-editor-layout'
import { writeSurfaceKeySuffix } from './write-surface'
import { expandHomeForMatch } from '../lib/workspace-path'
import { normalizeWritePath } from './write-path-normalization'

export const WRITE_PREVIEW_MODE_KEY = 'kun.write.preview-mode'
export const WRITE_ASSISTANT_OPEN_KEY = 'kun.write.assistant-open'
export const WRITE_ASSISTANT_MODEL_KEY = 'kun.write.assistant-model'
export const WRITE_ASSISTANT_PROVIDER_KEY = 'kun.write.assistant-provider'
const DEFAULT_WRITE_ASSISTANT_MODEL = DEFAULT_KUN_MODEL

export function readStoredPreviewMode(): WritePreviewMode {
  const raw = readBrowserStorageItem(WRITE_PREVIEW_MODE_KEY)
  return normalizeWriteViewMode(raw)
}

export function readStoredAssistantModel(): string {
  const stored = readBrowserStorageItem(WRITE_ASSISTANT_MODEL_KEY)
  const normalized = normalizeWriteAssistantModel(stored)
  if (stored !== null && stored.trim() !== normalized) {
    writeBrowserStorageItem(WRITE_ASSISTANT_MODEL_KEY, normalized)
  }
  return normalized
}

export function readStoredAssistantProviderId(): string {
  return readBrowserStorageItem(WRITE_ASSISTANT_PROVIDER_KEY)?.trim() ?? ''
}

export function normalizeWriteAssistantModel(model: string | null | undefined): string {
  const normalized = model?.trim() ?? ''
  return !normalized || normalized.toLowerCase() === 'auto'
    ? DEFAULT_WRITE_ASSISTANT_MODEL
    : normalized
}

export function normalizePath(value: string): string {
  return normalizeWritePath(value)
}

/** Lexical key for Work roots/paths: expands `~`, normalizes separators, and folds case on Windows. */
export function writeWorkspaceRootKey(value: string): string {
  const normalized = normalizePath(expandHomeForMatch(value.trim()))
  if (!normalized) return ''
  const platform = typeof window !== 'undefined' ? window.kunGui?.platform : undefined
  return platform === 'win32' || /^[A-Za-z]:(?:\/|$)/.test(normalized)
    ? normalized.toLowerCase()
    : normalized
}

export function pathsEqual(a: string, b: string): boolean {
  return writeWorkspaceRootKey(a) === writeWorkspaceRootKey(b)
}

export function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length)
  let index = 0
  while (index < max && a.charCodeAt(index) === b.charCodeAt(index)) index += 1
  return index
}


export function compactWorkspaceRoots(values: string[]): string[] {
  const seen = new Set<string>()
  const roots: string[] = []
  for (const value of values) {
    const normalized = normalizePath(value.trim())
    const key = writeWorkspaceRootKey(normalized)
    if (!normalized || !key || seen.has(key)) continue
    seen.add(key)
    roots.push(normalized)
  }
  return roots
}

export function normalizeWriteSettings(
  settings?: Partial<WriteSettingsV1> | null
): NormalizedWriteWorkspaceSettings {
  const defaultWorkspaceRoot = normalizePath(settings?.defaultWorkspaceRoot || DEFAULT_WRITE_WORKSPACE_ROOT)
  const activeWorkspaceRoot = normalizePath(settings?.activeWorkspaceRoot || defaultWorkspaceRoot)
  const workspaces = compactWorkspaceRoots([
    defaultWorkspaceRoot,
    activeWorkspaceRoot,
    ...(Array.isArray(settings?.workspaces) ? settings.workspaces : [])
  ])
  const rawInlineCompletion = (settings?.inlineCompletion ?? {}) as Partial<WriteInlineCompletionSettingsV1>
  const debounceMs = Number(rawInlineCompletion.debounceMs)
  const longDebounceMs = Number(rawInlineCompletion.longDebounceMs)
  const minAcceptScore = Number(rawInlineCompletion.minAcceptScore)
  const longMinAcceptScore = Number(rawInlineCompletion.longMinAcceptScore)
  const maxTokens = Number(rawInlineCompletion.maxTokens)
  const longMaxTokens = Number(rawInlineCompletion.longMaxTokens)
  const autoSaveDelayMs = Number(settings?.autoSaveDelayMs)
  const model = normalizeWriteInlineCompletionModel(rawInlineCompletion.model)
  const rawModel = typeof rawInlineCompletion.model === 'string' ? rawInlineCompletion.model.trim() : ''
  return {
    defaultWorkspaceRoot,
    activeWorkspaceRoot: workspaces.find((item) => pathsEqual(item, activeWorkspaceRoot)) ?? defaultWorkspaceRoot,
    workspaces: workspaces.length > 0 ? workspaces : [defaultWorkspaceRoot],
    autoSaveEnabled: settings?.autoSaveEnabled !== false,
    autoSaveDelayMs: Number.isFinite(autoSaveDelayMs)
      ? Math.max(MIN_WRITE_AUTOSAVE_DELAY_MS, Math.min(MAX_WRITE_AUTOSAVE_DELAY_MS, Math.round(autoSaveDelayMs)))
      : DEFAULT_WRITE_AUTOSAVE_DELAY_MS,
    // `write.documentEditorV2` (registered in shared normalizeWriteSettings):
    // off = markdown opens in the plain-text editor during the rollout.
    documentEditorV2: settings?.documentEditorV2 !== false,
    inlineCompletion: {
      enabled: rawInlineCompletion.enabled !== false,
      retrievalEnabled: rawInlineCompletion.retrievalEnabled !== false,
      longCompletionEnabled: rawInlineCompletion.longCompletionEnabled !== false,
      inheritProvider: typeof rawInlineCompletion.inheritProvider === 'boolean'
        ? rawInlineCompletion.inheritProvider
        : !rawInlineCompletion.providerId?.trim(),
      providerId: rawInlineCompletion.providerId?.trim() || '',
      apiKey: rawInlineCompletion.apiKey?.trim() || '',
      baseUrl: rawInlineCompletion.baseUrl?.trim() || '',
      inheritModel: typeof rawInlineCompletion.inheritModel === 'boolean'
        ? rawInlineCompletion.inheritModel
        : !rawModel || rawModel === DEFAULT_WRITE_INLINE_COMPLETION_MODEL,
      model,
      debounceMs: Number.isFinite(debounceMs)
        ? Math.max(150, Math.min(5_000, Math.round(debounceMs)))
        : DEFAULT_WRITE_INLINE_COMPLETION_DEBOUNCE_MS,
      longDebounceMs: Number.isFinite(longDebounceMs)
        ? Math.max(1_000, Math.min(15_000, Math.round(longDebounceMs)))
        : DEFAULT_WRITE_INLINE_LONG_COMPLETION_DEBOUNCE_MS,
      minAcceptScore: Number.isFinite(minAcceptScore)
        ? Math.max(0.1, Math.min(0.95, minAcceptScore))
        : DEFAULT_WRITE_INLINE_COMPLETION_MIN_ACCEPT_SCORE,
      longMinAcceptScore: Number.isFinite(longMinAcceptScore)
        ? Math.max(0.1, Math.min(0.95, longMinAcceptScore))
        : DEFAULT_WRITE_INLINE_LONG_COMPLETION_MIN_ACCEPT_SCORE,
      maxTokens: Number.isFinite(maxTokens)
        ? Math.max(16, Math.min(512, Math.round(maxTokens)))
        : DEFAULT_WRITE_INLINE_COMPLETION_MAX_TOKENS,
      longMaxTokens: Number.isFinite(longMaxTokens)
        ? Math.max(64, Math.min(1_024, Math.round(longMaxTokens)))
        : DEFAULT_WRITE_INLINE_LONG_COMPLETION_MAX_TOKENS
    },
    selectionAssist: normalizeWriteSelectionAssistSettings(settings?.selectionAssist),
    agentPresets: normalizeWriteAgentPresets(settings?.agentPresets),
    paperReading: normalizeWritePaperReadingSettings(settings?.paperReading),
    paperMode: normalizeWritePaperModeSettings(settings?.paperMode)
  }
}

type NormalizedWriteWorkspaceSettings = {
  defaultWorkspaceRoot: string
  activeWorkspaceRoot: string
  workspaces: string[]
  autoSaveEnabled: boolean
  autoSaveDelayMs: number
  documentEditorV2: boolean
  inlineCompletion: WriteInlineCompletionSettingsV1
  selectionAssist: WriteSelectionAssistSettingsV1
  agentPresets: WriteAgentPresetV1[]
  paperReading: WritePaperReadingSettingsV1
  paperMode: WritePaperModeSettingsV1
}

export function withResolvedInlineCompletionSettings(
  write: NormalizedWriteWorkspaceSettings,
  settings: Pick<AppSettingsV1, 'provider' | 'agents' | 'write'>
): NormalizedWriteWorkspaceSettings {
  return {
    ...write,
    inlineCompletion: {
      ...write.inlineCompletion,
      apiKey: resolveWriteInlineCompletionApiKey(settings as never),
      baseUrl: resolveWriteInlineCompletionBaseUrl(settings as never),
      model: resolveWriteInlineCompletionModel(settings as never)
    }
  }
}

export function writeBasenameFromPath(value: string): string {
  const normalized = normalizePath(value)
  const parts = normalized.split('/').filter(Boolean)
  return parts[parts.length - 1] || normalized
}

export function writeDirnameFromPath(value: string): string {
  const normalized = normalizePath(value)
  if (/^\/\/(?:[^/?]+\/[^/]+|\?\/UNC\/[^/]+\/[^/]+)$/i.test(normalized)) return normalized
  const index = normalized.lastIndexOf('/')
  if (index < 0) return normalized
  return normalizePath(normalized.slice(0, index + 1))
}

export function writeJoinPath(base: string, next: string): string {
  if (!base) return next
  const normalized = normalizePath(base)
  return `${normalized}${normalized.endsWith('/') ? '' : '/'}${next.replace(/^\/+/, '')}`
}

export function writeRelativeToWorkspace(workspaceRoot: string, filePath: string): string {
  const normalizedRoot = normalizePath(workspaceRoot)
  const normalizedFile = normalizePath(filePath)
  const prefix = normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`
  if (normalizedRoot && normalizedFile.startsWith(prefix)) return normalizedFile.slice(prefix.length)
  return writeBasenameFromPath(filePath)
}

export function activeFileStorageKey(workspaceRoot: string): string {
  return `kun.write.active-file:${normalizePath(workspaceRoot)}${writeSurfaceKeySuffix()}`
}

export function rememberActiveFile(workspaceRoot: string, nextPath: string | null): void {
  if (!workspaceRoot.trim()) return
  if (nextPath) {
    writeBrowserStorageItem(activeFileStorageKey(workspaceRoot), nextPath)
  } else {
    removeBrowserStorageItem(activeFileStorageKey(workspaceRoot))
  }
}

export function readRememberedActiveFile(workspaceRoot: string): string {
  return readBrowserStorageItem(activeFileStorageKey(workspaceRoot)) ?? ''
}

export function emptySelection(): WriteEditorSelectionState {
  return { text: '', ranges: [], charCount: 0 }
}

export function formatWriteImageLoadError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('No handler registered for')
    ? i18n.t('common:writeImageRestartRequired')
    : message
}

export function isMissingImageIpc(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('No handler registered for') ||
    message.includes('readWorkspaceImage is not a function')
}

export function imageMimeTypeFromPath(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.ico')) return 'image/x-icon'
  return ''
}

export function filterWriteEntries(entries: WorkspaceEntry[]): WorkspaceEntry[] {
  return entries.filter((entry) => {
    if (!isWriteWorkspaceEntry(entry)) return false
    const name = entry.path.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) ?? ''
    return name !== '.kun-write' && name !== '.kun-canvas' && name !== '.kun-design' &&
      name !== '.kun-whiteboards'
  })
}

export function initialState(): Pick<
  WriteWorkspaceState,
  | 'workspaceRoot'
  | 'rootDirectory'
  | 'entriesByDir'
  | 'expandedDirs'
  | 'loadingDirs'
  | 'treeError'
  | 'documentsByPath'
  | 'whiteboards'
  | 'whiteboardsLoading'
  | 'whiteboardsLoadedRoot'
  | 'whiteboardsLoadError'
  | 'editorLayout'
  | 'presentationViewByGroup'
  | 'activeFilePath'
  | 'activeFileKind'
  | 'activeWhiteboardId'
  | 'fileContent'
  | 'imageDataUrl'
  | 'imageMimeType'
  | 'pdfDataBase64'
  | 'pdfMimeType'
  | 'pdfMtimeMs'
  | 'fileSize'
  | 'fileTruncated'
  | 'fileError'
  | 'fileLoading'
  | 'saveStatus'
  | 'documentEpoch'
  | 'contentRevision'
  | 'persistedContent'
  | 'fileEncoding'
  | 'pendingAgentReview'
  | 'reviewActive'
  | 'selection'
  | 'quotedSelections'
  | 'recentEdits'
> {
  return {
    workspaceRoot: '',
    rootDirectory: '',
    entriesByDir: {},
    expandedDirs: new Set(),
    loadingDirs: {},
    treeError: null,
    documentsByPath: {},
    whiteboards: {},
    whiteboardsLoading: false,
    whiteboardsLoadedRoot: null,
    whiteboardsLoadError: null,
    presentationViewByGroup: {},
    editorLayout: {
      version: 1,
      orientation: 'single',
      ratio: 0.5,
      focusedGroupId: 'primary',
      groups: [{ id: 'primary', tabs: [], activePath: null }]
    },
    activeFilePath: null,
    activeFileKind: null,
    activeWhiteboardId: null,
    fileContent: '',
    imageDataUrl: '',
    imageMimeType: '',
    pdfDataBase64: '',
    pdfMimeType: '',
    pdfMtimeMs: 0,
    fileSize: 0,
    fileTruncated: false,
    fileError: null,
    fileLoading: false,
    saveStatus: 'saved',
    documentEpoch: 0,
    contentRevision: 0,
    persistedContent: '',
    fileEncoding: undefined,
    pendingAgentReview: null,
    reviewActive: false,
    selection: emptySelection(),
    quotedSelections: [],
    recentEdits: []
  }
}
