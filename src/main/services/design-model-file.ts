import { dialog, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { randomBytes } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, opendir, realpath, unlink } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { buildDesign3dBoardHtml, readDesign3dBoard } from '../../shared/design-3d'
import {
  DESIGN_MODEL_BOARD_PATTERN,
  DESIGN_MODEL_MAX_BYTES,
  DESIGN_MODEL_PATH_PATTERN,
  type DesignModelExportPayload,
  type DesignModelImportFinish,
  type DesignModelPickResult,
  type DesignModelReadResult,
  type DesignModelStagePayload,
  type DesignModelStageResult
} from '../../shared/design-model-file'
import { DESIGN_MODEL_EXTENSIONS, validDesignModel } from './design-model-format'
import type { BlenderExportRequest } from '../../shared/design-blender'
import { plateCheck } from '../../shared/sculta-print-check'
import { checkScultaSource, SCULTA_MAX_CHARS, type ScultaExportRequest, type ScultaExportResult, type ScultaFormat } from '../../shared/design-sculta'

const NO_FOLLOW = constants.O_NOFOLLOW ?? 0

class ModelError extends Error {}

function failure(error: unknown): { ok: false; message: string } {
  // OS and JSON parser errors may contain the selected absolute path or file contents.
  return { ok: false, message: error instanceof ModelError ? error.message : 'Unable to open this local 3D model.' }
}

function assertLocalPath(path: string): void {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || path.split(/[\\/]/).includes('..') ||
      (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(path))) {
    throw new ModelError('A local absolute path is required.')
  }
}

type Workspace = { path: string; identity: BigIntStats }

async function workspaceDirectory(path: string): Promise<Workspace> {
  assertLocalPath(path)
  const root = resolve(path)
  const identity = await lstat(root, { bigint: true })
  if (!identity.isDirectory()) throw new ModelError('Invalid workspace directory.')
  const canonical = await realpath(root)
  assertLocalPath(canonical)
  return { path: canonical, identity }
}

// Never use recursive mkdir or a workspace resolver with basename fallback. Check both
// components individually, including symlinks pointing to another in-workspace directory.
async function modelDirectory(root: Workspace, create: boolean, parts = ['.kun', 'design-models']): Promise<string> {
  // In particular, the root may have changed while the native picker was open.
  const current = await lstat(root.path, { bigint: true })
  if (!current.isDirectory() || current.dev !== root.identity.dev || current.ino !== root.identity.ino) {
    throw new ModelError('Workspace directory changed.')
  }
  let path = root.path
  for (const component of parts) {
    path = join(path, component)
    if (create) {
      try {
        await mkdir(path, { mode: 0o700 })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) {
      throw new ModelError('Invalid design model directory.')
    }
  }
  return path
}

function assertSameFile(expected: BigIntStats, actual: BigIntStats): void {
  if (!actual.isFile() || actual.nlink !== 1n || actual.ino !== expected.ino || actual.dev !== expected.dev) {
    throw new ModelError('The model must be a single regular file without links.')
  }
}

async function readRegularFile(path: string, limit: number, root?: Workspace): Promise<ArrayBuffer> {
  const before = await lstat(path, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n) throw new ModelError('A regular model file is required.')
  if (before.size <= 0n || before.size > BigInt(limit)) {
    if (limit !== DESIGN_MODEL_MAX_BYTES) throw new ModelError('Invalid design board size.')
    throw new ModelError('The model must be non-empty and no larger than 64 MiB.')
  }
  const file = await open(path, constants.O_RDONLY | NO_FOLLOW | (constants.O_NONBLOCK ?? 0))
  try {
    const opened = await file.stat({ bigint: true })
    assertSameFile(before, opened)
    if (root) await modelDirectory(root, false)
    // Use an exact, bounded backing store even if the file grows during I/O. Never
    // return the underlying slab of a pooled Buffer over IPC.
    const bytes = new ArrayBuffer(Number(before.size))
    const buffer = Buffer.from(bytes)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) throw new ModelError('Model changed while reading.')
      offset += bytesRead
    }
    const after = await file.stat({ bigint: true })
    assertSameFile(before, after)
    assertSameFile(before, await lstat(path, { bigint: true }))
    if (after.size !== before.size || after.mtimeNs !== before.mtimeNs) {
      throw new ModelError('Model changed while reading.')
    }
    return bytes
  } finally {
    await file.close()
  }
}

async function readChecked(path: string, extension: string, root?: Workspace): Promise<ArrayBuffer> {
  const bytes = await readRegularFile(path, DESIGN_MODEL_MAX_BYTES, root)
  if (!validDesignModel(Buffer.from(bytes), extension)) throw new ModelError('Invalid or unsupported 3D model format.')
  return bytes
}

type StagedFile = { path: string; identity: BigIntStats }
type PendingModel = { root: Workspace; owner: number; board?: StagedFile; model?: StagedFile }
const pendingModels = new Map<string, PendingModel>()

function registerPendingModel(pending: PendingModel): string {
  const importToken = randomBytes(16).toString('hex')
  // Bound abandoned receipts without deleting potentially published assets on expiry.
  if (pendingModels.size >= 256) pendingModels.delete(pendingModels.keys().next().value!)
  pendingModels.set(importToken, pending)
  return importToken
}

// Rollback is rare. Check every HTML version, not just the current drawing or
// active index. Incomplete scans must never authorize deletion. Valid 3D boards
// are at most 400k characters; do not read arbitrary large workspace files.
async function referenced(root: Workspace, model: string): Promise<boolean> {
  const directory = join(root.path, '.kun-design')
  let remaining = 20_000
  let budget = 128 * 1024 * 1024
  async function visit(dir: string, depth: number): Promise<boolean> {
    if (depth > 16 || await realpath(dir) !== dir) return true
    const entries = await opendir(dir)
    for await (const entry of entries) {
      if (--remaining < 0 || entry.isSymbolicLink()) return true
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (await visit(path, depth + 1)) return true
      } else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
        const file = await open(path, constants.O_RDONLY | NO_FOLLOW | (constants.O_NONBLOCK ?? 0))
        try {
          const info = await file.stat()
          if (!info.isFile()) return true
          if (info.size > 1_600_000) continue
          if ((budget -= info.size) < 0) return true
          const bytes = Buffer.alloc(info.size)
          if ((await file.read(bytes, 0, info.size, 0)).bytesRead !== info.size) return true
          const html = bytes.toString('utf8')
          if (html.includes(model) || readDesign3dBoard(html)?.model === model) return true
        } finally {
          await file.close()
        }
      }
    }
    return false
  }
  try {
    if (!(await lstat(directory)).isDirectory()) return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  return visit(directory, 0)
}

async function removeStagedFile(file: string, identity: BigIntStats): Promise<void> {
  const actual = await lstat(file, { bigint: true })
  assertSameFile(identity, actual)
  if (identity.ctimeNs !== actual.ctimeNs || identity.size !== actual.size) throw new ModelError('Model changed.')
  await unlink(file)
}

async function readBoardJson(directory: string): Promise<Record<string, unknown>> {
  const bytes = await readRegularFile(join(directory, 'meta.json'), 1_500_000)
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
}

// The renderer can only settle its own one-shot receipt, never request
// deletion by path. A committed, shared or replaced file is not disposable.
export async function finishDesignModelImport(
  { importToken, committed }: DesignModelImportFinish, owner = 0
): Promise<boolean> {
  const pending = pendingModels.get(importToken)
  if (!pending || pending.owner !== owner) return false
  pendingModels.delete(importToken)
  if (committed) return true
  const { root, model, board } = pending
  try {
    if (model) await modelDirectory(root, false)
    if (board) {
      // A lost IPC reply after meta.json was renamed must not break a published version.
      const parts = board.path.split('/').slice(0, -1)
      const meta = await readBoardJson(await modelDirectory(root, false, parts))
      if (!Array.isArray(meta.versions) || JSON.stringify(meta).includes(board.path)) return false
      const directory = await modelDirectory(root, false, parts)
      await removeStagedFile(join(directory, basename(board.path)), board.identity)
    }
    if (model) {
      if (await referenced(root, model.path)) return false
      await removeStagedFile(join(await modelDirectory(root, false), basename(model.path)), model.identity)
    }
    return true
  } catch {
    return false
  }
}

async function createModelFile(
  path: string, bytes: ArrayBuffer | string, checkDirectory: () => Promise<unknown>, isCurrent: () => boolean
): Promise<BigIntStats> {
  const checkWindow = () => {
    if (!isCurrent()) throw new ModelError('Design model window closed.')
  }
  checkWindow()
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, 0o600)
  let created: BigIntStats | undefined
  try {
    try {
      created = await file.stat({ bigint: true })
      await checkDirectory()
      assertSameFile(created, await lstat(path, { bigint: true }))
      checkWindow()
      await file.writeFile(typeof bytes === 'string' ? bytes : new Uint8Array(bytes))
    } finally {
      await file.close()
    }
    await checkDirectory()
    const saved = await lstat(path, { bigint: true })
    assertSameFile(created, saved)
    checkWindow()
    return saved
  } catch (error) {
    // A collision never reaches here. Never remove a replacement or follow a link on rollback.
    try {
      if (created) {
        await checkDirectory()
        assertSameFile(created, await lstat(path, { bigint: true }))
        await unlink(path)
      }
    } catch { /* Prefer leaving a partial file if ownership is uncertain. */ }
    throw error
  }
}

async function saveModel(
  root: Workspace, extension: string, bytes: ArrayBuffer, owner: number, isCurrent = () => true
): Promise<PendingModel> {
  const directory = await modelDirectory(root, true)
  const name = `${randomBytes(16).toString('hex')}.${extension}`
  const identity = await createModelFile(join(directory, name), bytes, () => modelDirectory(root, false), isCurrent)
  return { root, model: { path: `.kun/design-models/${name}`, identity }, owner }
}

function assertGlb(bytes: ArrayBuffer): void {
  if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > DESIGN_MODEL_MAX_BYTES) {
    throw new ModelError('The model must be non-empty and no larger than 64 MiB.')
  }
  if (!validDesignModel(Buffer.from(bytes), 'glb')) throw new ModelError('A self-contained GLB is required.')
}

const reservedName = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\s*\.|$)/i

function suggestedName(filename: string, format: ScultaFormat | BlenderExportRequest['format']): string {
  const stem = filename.trim().replace(/\.(?:glb|stl|3mf|step|sculta|blend|png)$/i, '').replace(/[^\p{L}\p{N} _()-]+/gu, '-').trim()
  const name = Array.from(stem).slice(0, 60).join('').trim()
  return `${name && !reservedName.test(name) ? name : 'model'}.${format}`
}

function assertExportDirectory(path: string): void {
  assertLocalPath(path)
  if (/[\\/]\.kun[\\/]design-models(?:[\\/]|$)/i.test(resolve(path))) {
    throw new ModelError('Choose a location outside the managed model directory.')
  }
}

/** Only stage immutable assets. The renderer publishes the sidecar after checking
 * its drawing is still current, then settles this receipt just like an import. */
export async function stageDesignModelVersion(
  { workspaceRoot, relativePath, title, bytes, nextVersion, sculta }: DesignModelStagePayload,
  isCurrent: () => boolean, owner: number
): Promise<DesignModelStageResult> {
  let importToken: string | undefined
  try {
    if (sculta !== undefined) checkScultaSource(sculta)
    else assertGlb(bytes)
    if (!isCurrent() || !DESIGN_MODEL_BOARD_PATTERN.test(relativePath) || !Number.isSafeInteger(nextVersion) ||
      nextVersion <= Number(basename(relativePath).slice(1, -5))) throw new ModelError('Invalid model board version.')
    const root = await workspaceDirectory(workspaceRoot)
    const parts = relativePath.split('/').slice(0, -1)
    const checkDirectory = () => modelDirectory(root, false, parts)
    const directory = await checkDirectory()
    const meta = await readBoardJson(directory)
    if (meta.kind !== 'html' || meta.relativePath !== relativePath || !Array.isArray(meta.versions)) {
      throw new ModelError('The saved model board changed.')
    }
    const source = await readRegularFile(join(directory, basename(relativePath)), 1_600_000)
    const scene = readDesign3dBoard(new TextDecoder('utf-8', { fatal: true }).decode(source))
    if (!scene) throw new ModelError('A saved model board is required.')
    if (scene.model) {
      const original = join(await modelDirectory(root, false), basename(scene.model))
      const info = await lstat(original, { bigint: true })
      assertSameFile(info, info)
    }
    if (sculta !== undefined && !scene.sculta) throw new ModelError('A Sculta source board is required.')
    const pending: PendingModel = sculta !== undefined ? { root, owner } : await saveModel(root, 'glb', bytes, owner, isCurrent)
    importToken = registerPendingModel(pending)
    const html = buildDesign3dBoardHtml({ version: 1, background: scene.background, model: pending.model?.path, sculta }, title)
    await checkDirectory()
    for (let version = nextVersion; version < nextVersion + 100 && Number.isSafeInteger(version); version++) {
      const name = `v${version}.html`
      try {
        const identity = await createModelFile(join(directory, name), html, checkDirectory, isCurrent)
        pending.board = { path: [...parts, name].join('/'), identity }
        return { ok: true, version, importToken }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    throw new ModelError('Could not allocate a free model board version.')
  } catch (error) {
    if (importToken) await finishDesignModelImport({ importToken, committed: false }, owner)
    return { ok: false, message: error instanceof ModelError ? error.message : 'Unable to save this model version.' }
  }
}

async function verifyPrintRevision(request: ScultaExportRequest): Promise<void> {
  if (!request.revision) return
  const { workspaceRoot, relativePath } = request.revision
  const changed = new ModelError('Model changed or still generating. Reopen the saved version before printing.')
  try {
    if (!DESIGN_MODEL_BOARD_PATTERN.test(relativePath)) throw changed
    const root = await workspaceDirectory(workspaceRoot)
    const directory = await modelDirectory(root, false, relativePath.split('/').slice(0, -1))
    const meta = await readBoardJson(directory)
    if (meta.kind !== 'html' || meta.relativePath !== relativePath ||
        (meta.previewStatus !== undefined && meta.previewStatus !== 'ready')) throw changed
    const bytes = await readRegularFile(join(directory, basename(relativePath)), 1_600_000)
    const scene = readDesign3dBoard(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (scene?.sculta !== request.source) throw changed
  } catch { throw changed }
}

export async function exportDesignModel(
  request: DesignModelExportPayload | ScultaExportRequest | BlenderExportRequest, parent: BrowserWindow, isCurrent: () => boolean
): Promise<ScultaExportResult> {
  const canceled = { ok: false, canceled: true } as const
  try {
    const format = 'format' in request ? request.format : 'glb'
    let bytes: ArrayBuffer | string
    if ('scene' in request) {
      const { buildBlender } = await import('./design-blender')
      const result = await buildBlender(request.scene)
      if (!result.ok) throw new ModelError('Blender render unavailable. Retry the preview first.')
      bytes = result.data[request.format].buffer
    } else if ('source' in request) {
      await verifyPrintRevision(request)
      checkScultaSource(request.source)
      if (request.format === 'sculta') bytes = request.source
      else {
        const { buildSculta } = await import('./design-sculta')
        const result = await buildSculta(request.source, request.format)
        if (!result.ok) return { ok: false, message: result.message }
        if ((format === '3mf' || format === 'stl') && result.report &&
            (!result.report.parts.length || result.report.parts.some(p => !p.watertight || p.size.some(n => !(n > 0))) ||
              plateCheck(request.source, result.report)?.issue)) {
          throw new ModelError('Check the mesh and mounting hole clearances before exporting.')
        }
        bytes = result.bytes
      }
    } else {
      assertGlb(request.bytes)
      bytes = request.bytes
    }
    if (!isCurrent()) return canceled
    const result = await dialog.showSaveDialog(parent, {
      title: 'Export 3D model',
      defaultPath: suggestedName(request.filename, format),
      filters: [{ name: format.toUpperCase(), extensions: [format] }]
    })
    if (result.canceled || !result.filePath || !isCurrent()) return canceled
    const selected = result.filePath
    assertLocalPath(selected)
    const name = basename(selected)
    const extension = extname(name)
    if ((extension && extension.toLowerCase() !== `.${format}`) || !name || /[\\/]$/.test(selected) ||
        /[<>:"/\\|?*\p{Cc}\p{Cf}]|[. ]$/u.test(name) || reservedName.test(name) || name.toLowerCase() === `.${format}`) {
      throw new ModelError(`Choose a valid .${format} filename.`)
    }
    // Reject both direct managed paths and aliases into them. Pin writes to the resolved parent.
    const directory = dirname(selected)
    assertExportDirectory(directory)
    const canonical = await realpath(directory)
    assertExportDirectory(canonical)
    const checkDirectory = async () => {
      if (await realpath(directory) !== canonical || await realpath(canonical) !== canonical) {
        throw new ModelError('Export directory changed.')
      }
    }
    const target = extension ? name : `${name}.${format}`
    const printable = 'source' in request && (format === '3mf' || format === 'stl')
    const studio = printable ? await import('./bambu-studio') : null
    const path = join(canonical, target)
    // Native save dialogs can remain open across a new model revision.
    if ('source' in request) await verifyPrintRevision(request)
    const identity = await createModelFile(path, bytes, checkDirectory, isCurrent)
    if (studio) return { ok: true, path, printToken: studio.issuePrintReceipt(parent.webContents, path, identity) }
    return { ok: true, path: join(directory, target) }
  } catch (error) {
    if (!isCurrent()) return canceled
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
      return { ok: false, message: 'File already exists. Choose a new filename.' }
    }
    return { ok: false, message: error instanceof ModelError ? error.message : 'Unable to export this 3D model.' }
  }
}

export async function pickDesignModel(
  { workspaceRoot, scultaOnly }: { workspaceRoot: string; scultaOnly?: boolean },
  parentWindow: BrowserWindow | null = null,
  isCurrent: () => boolean = () => true,
  owner = 0
): Promise<DesignModelPickResult> {
  try {
    const root = await workspaceDirectory(workspaceRoot)
    if (!isCurrent()) throw new ModelError('Design model window closed.')
    const options: OpenDialogOptions = {
      title: 'Pick a 3D model',
      properties: ['openFile', 'noResolveAliases'],
      filters: scultaOnly ? [{ name: 'Sculta', extensions: ['sculta'] }] : [{ name: '3D models', extensions: [...DESIGN_MODEL_EXTENSIONS, 'sculta'] }]
    }
    const result = parentWindow
      ? await dialog.showOpenDialog(parentWindow, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0 || !isCurrent()) {
      return { ok: false, cancelled: true, message: 'Model selection cancelled.' }
    }
    const source = result.filePaths[0]
    assertLocalPath(source)
    const extension = extname(source).slice(1).toLowerCase()
    if (scultaOnly && extension !== 'sculta') throw new ModelError('Expected a .sculta file.')
    if (extension === 'sculta') {
      const data = await readRegularFile(source, SCULTA_MAX_CHARS * 4)
      if (!isCurrent()) throw new ModelError('Design model window closed.')
      try {
        const sculta = new TextDecoder('utf-8', { fatal: true }).decode(data)
        checkScultaSource(sculta)
        return { ok: true, name: basename(source), sculta }
      } catch { throw new ModelError('Expected a self-contained UTF-8 .sculta file (≤32,768 characters).') }
    }
    if (!DESIGN_MODEL_EXTENSIONS.includes(extension)) throw new ModelError('Unsupported model extension.')
    const bytes = await readChecked(source, extension)
    if (!isCurrent()) throw new ModelError('Design model window closed.')
    const pending = await saveModel(root, extension, bytes, owner)
    const importToken = registerPendingModel(pending)
    if (!isCurrent()) {
      await finishDesignModelImport({ importToken, committed: false }, owner)
      throw new ModelError('Design model window closed.')
    }
    return { ok: true, path: pending.model!.path, name: basename(source), importToken }
  } catch (error) {
    return failure(error)
  }
}

export async function readDesignModel(
  { workspaceRoot, path }: { workspaceRoot: string; path: string }
): Promise<DesignModelReadResult> {
  try {
    const match = DESIGN_MODEL_PATH_PATTERN.exec(path)
    if (!match) throw new ModelError('Invalid design model path.')
    const root = await workspaceDirectory(workspaceRoot)
    const directory = await modelDirectory(root, false)
    const bytes = await readChecked(join(directory, basename(path)), match[1], root)
    return { ok: true, bytes }
  } catch (error) {
    return failure(error)
  }
}
