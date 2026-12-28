import { generatePaperBibtex, PaperCitationConflict } from '@shared/paper/paper-bibtex'
import type { PaperUnitMetaV2 } from '@shared/paper/paper-meta-v2'
import type { PaperLibraryMetaPatch } from '@shared/paper/paper-library-types'
import { confirmDialog } from '../lib/confirm-dialog'
import { revealWorkspacePathInFileManager } from '../lib/open-workspace-path'
import { usePaperStore } from '../write/paper/paper-store'
import { writeJoinPath } from '../write/write-workspace-store'
import { ensurePaperSpace, refreshPaperSpace } from './paper-space'
import { paperSpaceRootKey, patchPaperSpaceItem, usePaperSpaceStore, type PaperSpaceItem } from './paper-space-store'
import { trashPaperUnits } from './paper-unit-ops'

type Translate = (key: string, opts?: Record<string, unknown>) => string

export async function updatePaperSpaceItems(
  items: readonly PaperSpaceItem[], patch: PaperLibraryMetaPatch, t: Translate
): Promise<void> {
  const failed: PaperSpaceItem[] = []
  let message = ''
  for (const item of items) {
    const result = await window.kunGui.paperUpdateMeta({
      workspaceRoot: item.libraryRoot, unitDir: item.entry.unitDir, patch
    }).catch((error: unknown) => ({ ok: false as const, message: String(error) }))
    if (result.ok) patchPaperSpaceItem(item.libraryRoot, item.entry.unitDir, { meta: result.meta })
    else { failed.push(item); message ||= result.message }
  }
  usePaperSpaceStore.getState().setSelection(new Set(failed.map((item) => item.key)))
  if (failed.length) usePaperStore.getState().setNotice({
    tone: 'error', message: t('writePaperOpFailed', { count: failed.length, message })
  })
}

export async function trashPaperSpaceItems(items: readonly PaperSpaceItem[], t: Translate): Promise<void> {
  if (!items.length || !(await confirmDialog(t('writePaperTrashConfirm', { count: items.length })))) return
  const failed: string[] = []
  let message = ''
  const groups = new Map<string, { root: string; items: PaperSpaceItem[] }>()
  for (const item of items) {
    const key = paperSpaceRootKey(item.libraryRoot) || item.libraryRoot
    const group = groups.get(key)
    if (group) group.items.push(item)
    else groups.set(key, { root: item.libraryRoot, items: [item] })
  }
  const normalizeUnit = (unitDir: string): string => unitDir.replace(/\\/g, '/').replace(/\/+$/, '')
  for (const { root, items: groupItems } of groups.values()) {
    const unitDirs = [...new Set(groupItems.map((item) => item.entry.unitDir))]
    const outcome = await trashPaperUnits(unitDirs, root)
    for (const failure of outcome.failed) {
      const targetUnit = normalizeUnit(failure.unitDir)
      for (const item of groupItems) {
        if (normalizeUnit(item.entry.unitDir) === targetUnit) failed.push(item.key)
      }
      message ||= failure.message
    }
  }
  usePaperSpaceStore.getState().setSelection(new Set(failed))
  await refreshPaperSpace()
  if (failed.length) usePaperStore.getState().setNotice({
    tone: 'error', message: t('writePaperOpFailed', { count: failed.length, message })
  })
}

/** Export exactly the chosen rows, including legacy sources, without replacing a user's file. */
export async function exportPaperSpaceCitations(items: readonly PaperSpaceItem[], t: Translate): Promise<void> {
  if (!items.length) return
  try {
    const records: PaperUnitMetaV2[] = []
    for (const item of items) {
      const result = await window.kunGui.paperExportBibtex({ workspaceRoot: item.libraryRoot, unitDir: item.entry.unitDir })
      if (!result.ok) throw new Error(result.message)
      // An older host may return only BibTeX. Do not assume a stored key is free to rename.
      records.push(result.meta ?? { ...item.entry.meta, bibtex: result.bibtex })
    }
    const content = generatePaperBibtex(records)
    const workspaceRoot = await ensurePaperSpace()
    const path = `references-${new Date().toISOString().replace(/[:.]/g, '-')}.bib`
    const result = await window.kunGui.createWorkspaceFile({ workspaceRoot, path, content })
    if (!result.ok) throw new Error(result.message)
    usePaperStore.getState().setNotice({
      tone: 'success', message: t('writePaperBibtexExported', { path: writeJoinPath(workspaceRoot, path) }),
      action: {
        label: t(window.kunGui.platform === 'darwin' ? 'fileTreeRevealInFinder' : 'fileTreeRevealInFileManager'),
        run: () => { void revealWorkspacePathInFileManager(writeJoinPath(workspaceRoot, path), workspaceRoot) }
      }
    })
  } catch (error) {
    const message = error instanceof PaperCitationConflict
      ? t('paperCitationConflict', { key: error.key, titles: error.titles.join(' / ') })
      : t('writePaperErrorGeneric', { message: String(error) })
    usePaperStore.getState().setNotice({ tone: 'error', message })
  }
}
