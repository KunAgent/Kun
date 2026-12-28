/**
 * Paper-mode library service: recursive scan of `<root>/<papersDir>` for paper
 * units (groups = subdirectories), meta patching with v1→v2 upgrade-on-write,
 * group moves, and trash. Paths reaching this file are already canonicalized
 * and contained inside the workspace by the IPC layer.
 */
import { withPaperImportLock } from './paper-import-lock'
import { basename, join, relative, sep } from 'node:path'
import { lstat, mkdir, readdir, readFile } from 'node:fs/promises'
import {
  paperUnitMetaSchema,
  upgradePaperMeta,
  normalizePaperTags,
  type PaperUnitMetaV2
} from '../../../shared/paper/paper-meta-v2'
import type {
  PaperLibraryEntry,
  PaperLibraryMetaPatch
} from '../../../shared/paper/paper-library-types'
import { atomicWriteFile } from '../../atomic-json-file'
import { renamePaperUnitWithEvidence } from './paper-evidence-relocation'
import { readPaperEvidenceIdentity } from './paper-evidence-identity'
import { pathExists } from '../workspace-paths'
import {
  PaperUnitError,
  buildPaperNotesShell,
  importPaperUnitFromMeta,
  listPaperUnits,
  paperMetaPath,
  paperSourceUrlKey,
  paperTitleKey,
  workspaceRelativeDir
} from './paper-unit-service'
import {
  generatePaperBibtex,
  paperCiteKey,
  parseBibtexEntries
} from '../../../shared/paper/paper-bibtex'
import { arxivIdFromDoi, stripArxivVersion } from '../../../shared/paper/paper-ids'

/** Unit internals never hold nested units or groups. */
const PAPER_UNIT_CHILD_DIRS = new Set(['figures', 'marks', 'source', 'assets', '.cache'])
const SCAN_MAX_DEPTH = 3

export type ScannedPaperUnit = {
  /** Absolute unit dir. */
  dirAbs: string
  /** Library-root-relative unit dir (forward slashes). */
  unitDir: string
  meta: PaperUnitMetaV2
  /** Subgroup inside `<papersDir>/` ('' = top level). */
  group: string
  hasPdf: boolean
  hasNotes: boolean
  interpretationCount: number
}

function toSlashes(value: string): string {
  return value.split(sep).join('/')
}

/** Read `paper.json` accepting v1 or v2; upgrades v1 in memory only. */
export async function readPaperUnitMetaV2(unitDirAbs: string): Promise<PaperUnitMetaV2 | null> {
  try {
    const raw = await readFile(paperMetaPath(unitDirAbs), 'utf8')
    const parsed = paperUnitMetaSchema.safeParse(JSON.parse(raw))
    return parsed.success ? upgradePaperMeta(parsed.data) : null
  } catch {
    return null
  }
}

async function isPaperUnitDir(dirAbs: string): Promise<PaperUnitMetaV2 | null> {
  return readPaperUnitMetaV2(dirAbs)
}

async function scanDir(
  dirAbs: string,
  rootAbs: string,
  papersDirAbs: string,
  depth: number,
  out: ScannedPaperUnit[]
): Promise<void> {
  const meta = await isPaperUnitDir(dirAbs)
  if (meta) {
    const unitDir = toSlashes(relative(rootAbs, dirAbs))
    const group = toSlashes(relative(papersDirAbs, dirAbs))
      .split('/')
      .slice(0, -1)
      .join('/')
    let hasPdf = false
    let hasNotes = false
    try {
      const entries = await readdir(dirAbs, { withFileTypes: true })
      hasPdf = meta.pdfFile
        ? entries.some((entry) => entry.isFile() && entry.name === meta.pdfFile)
        : entries.some((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.pdf'))
      if (entries.some((entry) => entry.isFile() && entry.name === 'NOTES.md')) {
        const path = join(dirAbs, 'NOTES.md')
        const info = await lstat(path)
        if (info.isFile()) {
          // Never load a large notebook into the index. Imported templates fit comfortably under this bound.
          if (info.size > 256 * 1024) hasNotes = true
          else {
            const content = (await readFile(path, 'utf8')).replace(/\r\n/g, '\n').trim()
            hasNotes = Boolean(content && content !== buildPaperNotesShell(meta).trim())
          }
        }
      }
    } catch {
      // Unreadable unit dirs still surface with metadata only.
    }
    out.push({
      dirAbs,
      unitDir,
      meta,
      group,
      hasPdf,
      hasNotes,
      interpretationCount: meta.interpretations?.length ?? 0
    })
    return
  }
  // A paper unit may sit inside a folder at the maximum group depth.
  if (depth > SCAN_MAX_DEPTH) return
  let entries
  try {
    entries = await readdir(dirAbs, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('.') || PAPER_UNIT_CHILD_DIRS.has(entry.name)) continue
    await scanDir(join(dirAbs, entry.name), rootAbs, papersDirAbs, depth + 1, out)
  }
}

/** Recursive unit scan under `<rootAbs>/<papersDir>` (depth ≤ 3 below it). */
export async function scanPaperLibrary(
  rootAbs: string,
  papersDirAbs: string
): Promise<ScannedPaperUnit[]> {
  const out: ScannedPaperUnit[] = []
  if (!(await pathExists(papersDirAbs))) return out
  let entries
  try {
    entries = await readdir(papersDirAbs, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('.')) continue
    await scanDir(join(papersDirAbs, entry.name), rootAbs, papersDirAbs, 1, out)
  }
  out.sort((a, b) => a.unitDir.localeCompare(b.unitDir))
  return out
}

/**
 * Onboarding helper: scan each workspace for paper units so a folder that
 * already holds `<papersDir>/<unit>/paper.json` can be adopted as a library.
 */
export async function detectPaperLibraries(
  workspaces: readonly string[],
  papersDir: string
): Promise<{ workspaceRoot: string; unitCount: number }[]> {
  const candidates: { workspaceRoot: string; unitCount: number }[] = []
  for (const workspace of workspaces) {
    const root = workspace.trim()
    if (!root) continue
    const units = await listPaperUnits(join(root, papersDir))
    if (units.length > 0) candidates.push({ workspaceRoot: root, unitCount: units.length })
  }
  return candidates
}

function applyMetaPatch(meta: PaperUnitMetaV2, patch: PaperLibraryMetaPatch): PaperUnitMetaV2 {
  const next: PaperUnitMetaV2 = { ...meta, version: 2 }
  if (patch.title !== undefined) {
    const title = patch.title.trim()
    if (title) next.title = title
  }
  if (patch.authors !== undefined) {
    next.authors = patch.authors.map((author) => author.trim()).filter(Boolean)
  }
  if (patch.abstract !== undefined) next.abstract = patch.abstract?.trim() || undefined
  if (patch.year !== undefined) next.year = patch.year?.trim() || undefined
  if (patch.venue !== undefined) next.venue = patch.venue?.trim() || undefined
  if (patch.arxivId !== undefined) next.arxivId = patch.arxivId?.trim() || undefined
  if (patch.doi !== undefined) next.doi = patch.doi?.trim() || undefined
  if (patch.tags !== undefined) next.tags = normalizePaperTags(patch.tags)
  if (patch.projectChange) {
    // Apply one membership change to the latest record. Never replace other projects or move the unit.
    const projects = new Set(meta.projects)
    const name = patch.projectChange.name.split('/').map((part) => part.trim()).join('/')
    if (patch.projectChange.add) projects.add(name)
    else projects.delete(name)
    if (projects.size > 64) throw new PaperUnitError('invalid-unit', 'A paper may belong to at most 64 projects.')
    next.projects = [...projects]
  }
  if (patch.researchNote !== undefined) next.researchNote = patch.researchNote?.trim() || undefined
  if (patch.researchValue !== undefined) next.researchValue = patch.researchValue
  if (patch.usedInWriting !== undefined) next.usedInWriting = patch.usedInWriting || undefined
  if (patch.status !== undefined) {
    next.status = patch.status
    if (patch.status === 'read' && !next.readAt) next.readAt = new Date().toISOString()
    if (patch.status !== 'read') next.readAt = undefined
  }
  if (patch.rating !== undefined) {
    next.rating = patch.rating === null ? undefined : Math.min(5, Math.max(1, Math.round(patch.rating)))
  }
  if (patch.pdfFile !== undefined) next.pdfFile = patch.pdfFile?.trim() || undefined
  if (patch.needsReview !== undefined) next.needsReview = patch.needsReview || undefined
  return next
}

/**
 * Patch `paper.json`; the write upgrades the on-disk file to v2 because the
 * caller changed v2 fields (plan — v1 files stay untouched until edited).
 */
export async function updatePaperUnitMetaV2(
  unitDirAbs: string,
  patch: PaperLibraryMetaPatch
): Promise<PaperUnitMetaV2> {
  const current = await readPaperUnitMetaV2(unitDirAbs)
  if (!current) {
    throw new PaperUnitError('invalid-unit', 'paper.json is missing or invalid.')
  }
  const next = applyMetaPatch(current, patch)
  await atomicWriteFile(paperMetaPath(unitDirAbs), `${JSON.stringify(next, null, 2)}\n`)
  return next
}

/**
 * Move a unit into `<papersDir>/<group>` ('' = top level). The group is
 * validated like a new folder, so a moved paper always stays within the
 * depth the library scan reaches.
 */
export async function movePaperUnitToGroup(
  rootAbs: string,
  papersDirAbs: string,
  unitDirAbs: string,
  group: string
): Promise<{ unitDirAbs: string; unitDir: string }> {
  const insidePapers = toSlashes(relative(papersDirAbs, unitDirAbs))
  if (!insidePapers || insidePapers.startsWith('..') || insidePapers.startsWith('/')) {
    throw new PaperUnitError('invalid-unit', 'Paper unit is outside the papers directory.')
  }
  const normalized = normalizePaperGroupPath(group)
  if (normalized === null) throw new PaperUnitError('invalid-unit', 'Invalid folder name.')
  const targetParent = normalized ? await paperGroupDirAbs(papersDirAbs, normalized) : papersDirAbs
  await mkdir(targetParent, { recursive: true })
  const target = join(targetParent, basename(unitDirAbs))
  if (target === unitDirAbs) {
    return { unitDirAbs: target, unitDir: toSlashes(relative(rootAbs, target)) }
  }
  if (await pathExists(target)) {
    throw new PaperUnitError('io', `A paper already exists at ${toSlashes(relative(rootAbs, target))}.`)
  }
  await renamePaperUnitWithEvidence(rootAbs, unitDirAbs, target)
  return { unitDirAbs: target, unitDir: toSlashes(relative(rootAbs, target)) }
}

/** Portable folder segment: no reserved path characters or control chars. */
function validFolderSegment(segment: string): boolean {
  if (/[<>:"|?*]/.test(segment)) return false
  return [...segment].every((char) => char.charCodeAt(0) >= 32)
}

/**
 * Normalize a folder path under `<papersDir>/` ('' = top level). Returns null
 * for empty/dot segments, reserved names or characters, and paths deeper
 * than the library scan reaches (3 levels).
 */
export function normalizePaperGroupPath(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const segments = trimmed.replace(/\\/g, '/').split('/').map((segment) => segment.trim())
  const invalid = segments.length > SCAN_MAX_DEPTH
    || segments.some((segment) => !segment || segment.startsWith('.') || PAPER_UNIT_CHILD_DIRS.has(segment) || !validFolderSegment(segment))
  return invalid ? null : segments.join('/')
}

/**
 * Absolute dir for a normalized non-empty group. Refuses symlinked segments
 * and segments that are existing paper units (no folders inside a paper).
 */
async function paperGroupDirAbs(papersDirAbs: string, group: string): Promise<string> {
  let current = papersDirAbs
  for (const segment of group.split('/')) {
    current = join(current, segment)
    const existing = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (existing?.isSymbolicLink()) {
      throw new PaperUnitError('invalid-unit', 'A folder path cannot contain a symbolic link.')
    }
    if (await isPaperUnitDir(current)) {
      throw new PaperUnitError('invalid-unit', 'A paper already uses this folder name.')
    }
  }
  const inside = toSlashes(relative(papersDirAbs, current))
  if (!inside || inside.startsWith('..')) throw new PaperUnitError('invalid-unit', 'Folder escapes the papers directory.')
  return current
}

/**
 * Create `<papersDir>/<group>` (nested paths allowed, depth <= 3) and return
 * the normalized group.
 */
export async function createPaperGroup(papersDirAbs: string, rawGroup: string): Promise<string> {
  const group = normalizePaperGroupPath(rawGroup)
  if (!group) throw new PaperUnitError('invalid-unit', 'Invalid folder name.')
  await mkdir(await paperGroupDirAbs(papersDirAbs, group), { recursive: true })
  return group
}

/** List every folder beneath `<papersDir>/`, including empty nested folders. */
export async function listPaperGroups(papersDirAbs: string): Promise<string[]> {
  const groups = new Set<string>()
  const collect = async (dirAbs: string, prefix: string, depth: number): Promise<void> => {
    if (depth >= SCAN_MAX_DEPTH) return
    if (await isPaperUnitDir(dirAbs)) return
    let entries
    try {
      entries = await readdir(dirAbs, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      if (PAPER_UNIT_CHILD_DIRS.has(entry.name)) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const childAbs = join(dirAbs, entry.name)
      if (await isPaperUnitDir(childAbs)) {
        continue
      }
      groups.add(rel)
      await collect(childAbs, rel, depth + 1)
    }
  }
  if (await pathExists(papersDirAbs)) {
    try {
      const entries = await readdir(papersDirAbs, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const childAbs = join(papersDirAbs, entry.name)
        if (await isPaperUnitDir(childAbs)) continue
        groups.add(entry.name)
        await collect(childAbs, entry.name, 1)
      }
    } catch {
      // unreadable papers dir → no groups
    }
  }
  groups.delete('')
  return [...groups].sort((a, b) => a.localeCompare(b))
}

export type { PaperLibraryEntry }

export function scannedUnitToEntry(
  unit: ScannedPaperUnit,
  local?: { favoriteFor?: string | null; lastOpenedAt?: string; lastPage?: number; pageCount?: number }
): PaperLibraryEntry {
  return {
    unitDir: unit.unitDir,
    meta: unit.meta,
    hasPdf: unit.hasPdf,
    hasNotes: unit.hasNotes,
    interpretationCount: unit.interpretationCount,
    group: unit.group,
    ...(local?.favoriteFor === unit.meta.importedAt ? { favorite: true } : {}),
    ...(local?.lastOpenedAt ? { lastOpenedAt: local.lastOpenedAt } : {}),
    ...(local?.lastPage ? { lastPage: local.lastPage } : {}),
    ...(local?.pageCount ? { pageCount: local.pageCount } : {})
  }
}

// ---- BibTeX -------------------------------------------------------------------

/** Prefer authored keys; otherwise reuse a previously captured identity without creating one. */
async function metaForPaperBibtexExport(unitDirAbs: string, meta: PaperUnitMetaV2): Promise<PaperUnitMetaV2> {
  if (meta.citeKey?.trim() || meta.bibtex?.trim()) return meta
  const identity = await readPaperEvidenceIdentity(unitDirAbs)
  return identity ? { ...meta, citeKey: identity.citeKey } : meta
}

/** `.bib` text for one unit dir or the whole scanned library. */
/** Resolve stable evidence identities on the same read used for a single-paper export. */
export async function readPaperExportMeta(unitDirAbs: string): Promise<PaperUnitMetaV2> {
  const meta = await readPaperUnitMetaV2(unitDirAbs)
  if (!meta) throw new PaperUnitError('invalid-unit', 'paper.json is missing or invalid.')
  return metaForPaperBibtexExport(unitDirAbs, meta)
}

export async function exportPaperBibtex(
  rootAbs: string,
  papersDirAbs: string,
  unitDirAbs?: string
): Promise<string> {
  if (unitDirAbs) return generatePaperBibtex([await readPaperExportMeta(unitDirAbs)])
  const units = await scanPaperLibrary(rootAbs, papersDirAbs)
  const metas = await Promise.all(units.map((unit) => metaForPaperBibtexExport(unit.dirAbs, unit.meta)))
  return generatePaperBibtex(metas)
}

export type PaperBibtexImportEntry = {
  citeKey: string
  ok: boolean
  unitDir?: string
  workspaceRoot?: string
  meta?: PaperUnitMetaV2
  reused?: boolean
  message?: string
}

/** Slug for a BibTeX-derived unit: first-author + year + title word. */
function bibtexSlug(fields: Record<string, string>, citeKey: string): string {
  const author = fields.author?.split(/\s+and\s+/)[0]?.split(/\s+/).filter(Boolean).at(-1) ?? ''
  const year = fields.year?.match(/\d{4}/)?.[0] ?? ''
  const word = fields.title?.toLowerCase().match(/[a-z0-9]{4,}/)?.[0] ?? ''
  const slug = [author.toLowerCase(), year, word].filter(Boolean).join('-').replace(/[^a-z0-9-]/g, '')
  return slug || citeKey.replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'paper'
}

/**
 * Import `.bib` entries as metadata-only units: dedupe by
 * arXiv → DOI → title+year; existing notes, metadata and marks remain untouched. `downloadPdfs` stays false here — PDF
 * fetching runs through the normal `paperImport` path afterwards.
 */
export async function importPaperBibtex(
  rootAbs: string,
  papersDirAbs: string,
  bibtex: string,
  signal?: AbortSignal,
  targetDirAbs = papersDirAbs,
  sources: readonly { workspaceRoot: string; papersAbs: string }[] = []
): Promise<{ imported: number; skipped: number; entries: PaperBibtexImportEntry[] }> {
  return withPaperImportLock(papersDirAbs, () => {
    signal?.throwIfAborted()
    return importPaperBibtexUnlocked(rootAbs, papersDirAbs, bibtex, signal, targetDirAbs, sources)
  })
}

async function importPaperBibtexUnlocked(
  rootAbs: string,
  papersDirAbs: string,
  bibtex: string,
  signal?: AbortSignal,
  targetDirAbs = papersDirAbs,
  sources: readonly { workspaceRoot: string; papersAbs: string }[] = []
): Promise<{ imported: number; skipped: number; entries: PaperBibtexImportEntry[] }> {
  const parsed = parseBibtexEntries(bibtex)
  if (parsed.length === 0) {
    throw new PaperUnitError('invalid-input', 'No BibTeX entries found.')
  }
  const takenKeys = new Set<string>()
  const sameRoot = (a: string, b: string): boolean =>
    process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  const existing = (await Promise.all([
    { workspaceRoot: rootAbs, papersAbs: papersDirAbs },
    ...sources.filter((source) => !sameRoot(source.workspaceRoot, rootAbs))
  ].map(async (source) => (await scanPaperLibrary(source.workspaceRoot, source.papersAbs))
    .map((unit) => ({ ...unit, workspaceRoot: source.workspaceRoot }))))).flat()
  for (const unit of existing) {
    if (unit.meta.citeKey) takenKeys.add(unit.meta.citeKey)
  }
  const arxivKeyOf = (arxivId: string | undefined, doi: string | undefined): string =>
    arxivId ? stripArxivVersion(arxivId).toLowerCase() : (arxivIdFromDoi(doi)?.toLowerCase() ?? '')
  const matchExisting = (ids: { arxivId?: string; doi?: string; sourceUrl?: string; title?: string; year?: string }) => {
    const wantArxiv = arxivKeyOf(ids.arxivId, ids.doi)
    const wantUrl = paperSourceUrlKey(ids.sourceUrl)
    const wantTitle = ids.title ? paperTitleKey(ids.title) : ''
    return existing.find((unit) => {
      const unitArxiv = arxivKeyOf(unit.meta.arxivId, unit.meta.doi)
      if (wantArxiv && unitArxiv && unitArxiv === wantArxiv) return true
      if (ids.doi && unit.meta.doi?.toLowerCase() === ids.doi.toLowerCase()) return true
      if (wantUrl && unit.meta.sourceUrl && paperSourceUrlKey(unit.meta.sourceUrl) === wantUrl) return true
      if (wantTitle && unit.meta.title && paperTitleKey(unit.meta.title) === wantTitle) {
        return !ids.year || !unit.meta.year || unit.meta.year === ids.year
      }
      return false
    })
  }
  const entries: PaperBibtexImportEntry[] = []
  let imported = 0
  let skipped = 0
  for (const entry of parsed) {
    signal?.throwIfAborted()
    const fields = entry.fields
    const title = fields.title?.trim()
    if (!title) {
      entries.push({ citeKey: entry.citeKey, ok: false, message: 'entry has no title' })
      skipped += 1
      continue
    }
    const arxivId = fields.eprint ?? fields.arxivid
    const doi = fields.doi
    const year = fields.year?.match(/\d{4}/)?.[0]
    const hit = matchExisting({ arxivId, doi, sourceUrl: fields.url, title, year })
    if (hit) {
      entries.push({ citeKey: entry.citeKey, ok: true, unitDir: hit.unitDir, workspaceRoot: hit.workspaceRoot, meta: hit.meta, reused: true })
      skipped += 1
      continue
    }
    const citeKey = paperCiteKey(
      { citeKey: entry.citeKey, title, authors: [], year },
      takenKeys
    )
    takenKeys.add(citeKey)
    const created = await importPaperUnitFromMeta({
      parentAbs: targetDirAbs,
      slugHint: bibtexSlug(fields, citeKey),
      meta: {
        title,
        authors: fields.author?.split(/\s+and\s+/).map((a) => a.trim()).filter(Boolean) ?? [],
        abstract: fields.abstract,
        year,
        venue: fields.journal ?? fields.booktitle ?? fields.publisher,
        arxivId: (arxivId ? stripArxivVersion(arxivId) : '') || arxivIdFromDoi(doi) || undefined,
        doi,
        sourceUrl: fields.url,
        pdfUrl: fields.url?.toLowerCase().endsWith('.pdf') ? fields.url : undefined,
        bibtex: entry.raw,
        citeKey,
        source: 'bibtex'
      }
    })
    const unitDir = workspaceRelativeDir(rootAbs, created.unitDir)
    entries.push({ citeKey, ok: true, unitDir, workspaceRoot: rootAbs, meta: created.meta, reused: false })
    existing.push({ dirAbs: created.unitDir, unitDir, meta: created.meta, workspaceRoot: rootAbs, group: '', hasPdf: false, hasNotes: false, interpretationCount: 0 })
    imported += 1
  }
  return { imported, skipped, entries }
}
