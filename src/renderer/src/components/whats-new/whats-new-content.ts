import type { ReleaseNotice } from '@shared/release-notice'
import {
  compareVersions,
  parseReleaseNotes,
  type ReleaseNotesLanguage,
  type ReleaseNotesSummary
} from '@shared/release-notes-summary'

type ReleaseLoader = () => Promise<string>

/**
 * Curated release notes ship inside the renderer bundle: each
 * `release/release-v<version>.md` becomes its own lazy chunk, so the dialog
 * works offline and only loads the versions it shows.
 * Type both results, not the glob calls: Vitest's filesystem cache only
 * detects plain calls when deciding to rescan for newly added releases.
 */
const RELEASE_FILES = import.meta.glob('../../../../../release/release-v*.md', {
  query: '?raw',
  import: 'default'
}) as Record<string, ReleaseLoader>

/** Only files shipped with Kun can illustrate an announcement. Markdown URLs are never loaded. */
const PREVIEW_FILES = import.meta.glob('../../../../../release/previews/v*/*.{webp,png}', {
  query: '?url&no-inline',
  import: 'default',
  eager: true
}) as Record<string, string>

function bundledPreviews(files: Record<string, string>, version: string, language: ReleaseNotesLanguage): Record<string, string> {
  const previews: Record<string, string> = {}
  for (const [path, url] of Object.entries(files)) {
    const match = /\/previews\/v([^/]+)\/([1-3](?:-\d+)?)(?:\.(zh|en))?\.(?:webp|png)$/.exec(path)
    if (!match || match[1] !== version) continue
    const [, , slot, locale] = match
    if (locale === language || (!locale && !previews[slot])) previews[slot] = url
  }
  return previews
}

/** Versions skipped in one jump that still get their own collapsed row. */
const MAX_OLDER_VERSIONS = 5

export type WhatsNewContent = {
  version: string
  previousVersion?: string
  changelogUrl: string
  current: ReleaseNotesSummary | null
  /** Local artwork by one-based card or card-step number, e.g. 2 or 2-1. */
  previews?: Record<string, string>
  /** Versions between the previous and the current one, newest first. */
  older: ReleaseNotesSummary[]
}

function bundledReleases(files: Record<string, ReleaseLoader>): Map<string, ReleaseLoader> {
  const releases = new Map<string, ReleaseLoader>()
  for (const [path, load] of Object.entries(files)) {
    const version = /release-v([^/]+)\.md$/.exec(path)?.[1]
    if (version) releases.set(version, load)
  }
  return releases
}

async function loadSummary(
  load: ReleaseLoader | undefined,
  version: string,
  language: ReleaseNotesLanguage
): Promise<ReleaseNotesSummary | null> {
  if (!load) return null
  try {
    return parseReleaseNotes(await load(), version, language)
  } catch {
    return null
  }
}

export async function loadWhatsNewContent(
  notice: ReleaseNotice,
  language: ReleaseNotesLanguage,
  files: Record<string, ReleaseLoader> = RELEASE_FILES,
  previewFiles: Record<string, string> = PREVIEW_FILES
): Promise<WhatsNewContent> {
  const releases = bundledReleases(files)
  const version = notice.version.replace(/^v/i, '')
  const bundled = await loadSummary(releases.get(version), version, language)
  const current = bundled ?? (notice.releaseNotes ? parseReleaseNotes(notice.releaseNotes, version, language) : null)
  const previews = bundled ? bundledPreviews(previewFiles, version, language) : {}
  const previous = notice.previousVersion?.replace(/^v/i, '')
  const olderVersions = previous
    ? [...releases.keys()]
      .filter((candidate) => compareVersions(candidate, previous) > 0 && compareVersions(candidate, version) < 0)
      .sort((a, b) => compareVersions(b, a))
      .slice(0, MAX_OLDER_VERSIONS)
    : []
  const older = (await Promise.all(
    olderVersions.map((candidate) => loadSummary(releases.get(candidate), candidate, language))
  )).filter((summary): summary is ReleaseNotesSummary => summary !== null)
  return {
    version,
    ...(previous ? { previousVersion: previous } : {}),
    changelogUrl: notice.changelogUrl,
    current,
    ...(Object.keys(previews).length ? { previews } : {}),
    older
  }
}

export function releaseNotesLanguage(locale: string | undefined): ReleaseNotesLanguage {
  return locale?.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}
