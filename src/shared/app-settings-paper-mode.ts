import { compactStrings, compactWorkspacePaths } from './app-settings-normalizers'
import type {
  WritePaperModeFeedV1,
  WritePaperModeSettingsPatchV1,
  WritePaperModeSettingsV1
} from './app-settings-types-paper-mode'
import type { PaperSearchSource } from './paper/paper-search'
import { DEFAULT_PAPER_SEARCH_SOURCES, PAPER_SEARCH_SOURCES } from './paper/paper-search'

export const PAPER_MODE_MAX_LIBRARIES = 64
export const PAPER_MODE_MAX_FEEDS = 64
export const PAPER_MODE_FEED_URL_MAX_CHARS = 2000
export const PAPER_MODE_FEED_TITLE_MAX_CHARS = 120
export const PAPER_MODE_MAX_ARXIV_CATEGORIES = 16
export const PAPER_MODE_DEFAULT_ARXIV_CATEGORIES = ['cs.CL', 'cs.AI', 'cs.LG', 'cs.SE']

export function defaultWritePaperModeSettings(): WritePaperModeSettingsV1 {
  return {
    enabled: false,
    libraries: [],
    activeLibrary: '',
    workspaceInitialized: false,
    autoMarkReading: true,
    translate: {
      targetLanguage: 'zh',
      inheritModel: true,
      providerId: '',
      model: '',
      autoTranslateSelection: false
    },
    discover: {
      arxivCategories: [...PAPER_MODE_DEFAULT_ARXIV_CATEGORIES],
      feeds: [],
      rankMode: 'lexical',
      embedding: { baseUrl: '', apiKey: '', model: '' }
    },
    scholar: {
      semanticScholarApiKey: '',
      crossrefMailto: '',
      onlineReferences: true
    },
    search: {
      enabledSources: [...DEFAULT_PAPER_SEARCH_SOURCES],
      semanticScholarApiKey: '',
      coreApiKey: '',
      openAlexMailto: '',
      unpaywallEmail: ''
    },
    reader: { paperTone: 'white' }
  }
}

const PAPER_TONES = new Set(['white', 'sepia', 'green', 'dark'])
const PAPER_SEARCH_SOURCE_SET = new Set<string>(PAPER_SEARCH_SOURCES)

function normalizeSearchSources(input: unknown, fallback: PaperSearchSource[]): PaperSearchSource[] {
  const valid = compactStrings(input)
    .map((value) => value.trim())
    .filter((value): value is PaperSearchSource => PAPER_SEARCH_SOURCE_SET.has(value))
  return valid.length > 0 ? [...new Set(valid)] : [...fallback]
}

function normalizeFeeds(input: unknown): WritePaperModeFeedV1[] {
  if (!Array.isArray(input)) return []
  const feeds: WritePaperModeFeedV1[] = []
  const seenIds = new Set<string>()
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue
    const candidate = raw as Partial<WritePaperModeFeedV1>
    const url = typeof candidate.url === 'string'
      ? candidate.url.trim().slice(0, PAPER_MODE_FEED_URL_MAX_CHARS)
      : ''
    // `kun-paper-search://` encodes a saved search subscription (plan P5).
    if (!url.startsWith('https://') && !url.startsWith('kun-paper-search://')) continue
    const id = typeof candidate.id === 'string' && candidate.id.trim()
      ? candidate.id.trim().slice(0, 64)
      : `feed-${feeds.length + 1}`
    if (seenIds.has(id)) continue
    seenIds.add(id)
    feeds.push({
      id,
      url,
      title: typeof candidate.title === 'string'
        ? candidate.title.trim().slice(0, PAPER_MODE_FEED_TITLE_MAX_CHARS)
        : ''
    })
    if (feeds.length >= PAPER_MODE_MAX_FEEDS) break
  }
  return feeds
}

function normalizeArxivCategories(input: unknown, fallback: string[]): string[] {
  const categories = compactStrings(input)
    .map((value) => value.trim())
    .filter((value) => /^[a-zA-Z][a-zA-Z0-9._-]{0,31}$/.test(value))
    .slice(0, PAPER_MODE_MAX_ARXIV_CATEGORIES)
  return categories.length > 0 ? categories : [...fallback]
}

export function normalizeWritePaperModeSettings(
  input: WritePaperModeSettingsPatchV1 | undefined
): WritePaperModeSettingsV1 {
  const defaults = defaultWritePaperModeSettings()
  const source = input ?? {}
  const libraries = compactWorkspacePaths(source.libraries).slice(0, PAPER_MODE_MAX_LIBRARIES)
  const activeLibrary = typeof source.activeLibrary === 'string' ? source.activeLibrary.trim() : ''
  const translate = source.translate ?? {}
  const discover = source.discover ?? {}
  const scholar = source.scholar ?? {}
  const search = source.search ?? {}
  const reader = source.reader ?? {}
  return {
    enabled: source.enabled === true,
    libraries,
    activeLibrary,
    workspaceInitialized: source.workspaceInitialized === true || !!activeLibrary || libraries.length > 0,
    autoMarkReading: source.autoMarkReading !== false,
    translate: {
      targetLanguage: translate.targetLanguage === 'en' ? 'en' : 'zh',
      inheritModel: translate.inheritModel !== false,
      providerId: typeof translate.providerId === 'string' ? translate.providerId.trim() : '',
      model: typeof translate.model === 'string' ? translate.model.trim() : '',
      autoTranslateSelection: translate.autoTranslateSelection === true
    },
    discover: {
      arxivCategories: normalizeArxivCategories(
        discover.arxivCategories,
        defaults.discover.arxivCategories
      ),
      feeds: normalizeFeeds(discover.feeds),
      rankMode:
        discover.rankMode === 'embedding' || discover.rankMode === 'off'
          ? discover.rankMode
          : 'lexical',
      embedding: {
        baseUrl: typeof discover.embedding?.baseUrl === 'string' ? discover.embedding.baseUrl.trim() : '',
        apiKey: typeof discover.embedding?.apiKey === 'string' ? discover.embedding.apiKey.trim() : '',
        model: typeof discover.embedding?.model === 'string' ? discover.embedding.model.trim() : ''
      }
    },
    scholar: {
      // Folded into `search.semanticScholarApiKey` (the single S2 key).
      semanticScholarApiKey: '',
      crossrefMailto:
        typeof scholar.crossrefMailto === 'string' ? scholar.crossrefMailto.trim().slice(0, 200) : '',
      onlineReferences: scholar.onlineReferences !== false
    },
    search: {
      enabledSources: normalizeSearchSources(search.enabledSources, defaults.search.enabledSources),
      semanticScholarApiKey:
        (typeof search.semanticScholarApiKey === 'string' ? search.semanticScholarApiKey.trim() : '').slice(0, 512) ||
        (typeof scholar.semanticScholarApiKey === 'string' ? scholar.semanticScholarApiKey.trim().slice(0, 512) : ''),
      coreApiKey:
        typeof search.coreApiKey === 'string' ? search.coreApiKey.trim().slice(0, 512) : '',
      openAlexMailto:
        typeof search.openAlexMailto === 'string' ? search.openAlexMailto.trim().slice(0, 320) : '',
      unpaywallEmail:
        typeof search.unpaywallEmail === 'string' ? search.unpaywallEmail.trim().slice(0, 320) : ''
    },
    reader: {
      paperTone: PAPER_TONES.has(reader.paperTone ?? '') ? reader.paperTone! : defaults.reader.paperTone
    }
  }
}

/** Nested-merge patch for `write.paperMode`, mirroring mergeWriteSettings. */
export function mergeWritePaperModeSettings(
  current: WritePaperModeSettingsV1,
  patch: WritePaperModeSettingsPatchV1 | undefined
): WritePaperModeSettingsV1 {
  const discoverPatch = patch?.discover ?? {}
  const nextDiscover: WritePaperModeSettingsPatchV1['discover'] = {
    ...current.discover,
    ...discoverPatch,
    embedding: { ...current.discover.embedding, ...(discoverPatch.embedding ?? {}) }
  }
  return normalizeWritePaperModeSettings({
    ...current,
    ...(patch ?? {}),
    // A stale settings projection must not undo an explicit workspace removal.
    workspaceInitialized: current.workspaceInitialized || !!current.activeLibrary ||
      current.libraries.length > 0 || patch?.workspaceInitialized === true,
    translate: { ...current.translate, ...(patch?.translate ?? {}) },
    discover: nextDiscover,
    scholar: { ...current.scholar, ...(patch?.scholar ?? {}) },
    search: { ...current.search, ...(patch?.search ?? {}) },
    reader: { ...current.reader, ...(patch?.reader ?? {}) }
  })
}
