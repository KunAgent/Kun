import { dialog, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { randomBytes } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import {
  DESIGN_MODEL_PATH_PATTERN,
  type DesignModelPickResult,
  type DesignModelReadResult
} from '../../shared/design-model-file'
import { DESIGN_MODEL_EXTENSIONS, validDesignModel } from './design-model-format'

const MAX_BYTES = 64 * 1024 * 1024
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
async function modelDirectory(root: Workspace, create: boolean): Promise<string> {
  // In particular, the root may have changed while the native picker was open.
  const current = await lstat(root.path, { bigint: true })
  if (!current.isDirectory() || current.dev !== root.identity.dev || current.ino !== root.identity.ino) {
    throw new ModelError('Workspace directory changed.')
  }
  let path = root.path
  for (const component of ['.kun', 'design-models']) {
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

async function readChecked(path: string, extension: string, root?: Workspace): Promise<ArrayBuffer> {
  const before = await lstat(path, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n) throw new ModelError('A regular model file is required.')
  if (before.size <= 0n || before.size > BigInt(MAX_BYTES)) {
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
    if (!validDesignModel(buffer, extension)) throw new ModelError('Invalid or unsupported 3D model format.')
    return bytes
  } finally {
    await file.close()
  }
}

async function saveModel(root: Workspace, extension: string, bytes: ArrayBuffer): Promise<string> {
  const directory = await modelDirectory(root, true)
  const name = `${randomBytes(16).toString('hex')}.${extension}`
  const path = join(directory, name)
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, 0o600)
  try {
    const created = await file.stat({ bigint: true })
    const verify = async (): Promise<void> => {
      await modelDirectory(root, false)
      assertSameFile(created, await lstat(path, { bigint: true }))
    }
    await verify()
    try {
      await file.writeFile(new Uint8Array(bytes))
      await verify()
    } catch (error) {
      // Only clean up our own incomplete file, never an existing collision or replacement.
      await verify().then(() => unlink(path)).catch(() => undefined)
      throw error
    }
    return `.kun/design-models/${name}`
  } finally {
    await file.close()
  }
}

export async function pickDesignModel(
  { workspaceRoot }: { workspaceRoot: string },
  parentWindow: BrowserWindow | null = null,
  isCurrent: () => boolean = () => true
): Promise<DesignModelPickResult> {
  try {
    const root = await workspaceDirectory(workspaceRoot)
    if (!isCurrent()) throw new ModelError('Design model window closed.')
    const options: OpenDialogOptions = {
      title: 'Pick a 3D model',
      properties: ['openFile', 'noResolveAliases'],
      filters: [{ name: '3D models', extensions: DESIGN_MODEL_EXTENSIONS }]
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
    if (!DESIGN_MODEL_EXTENSIONS.includes(extension)) throw new ModelError('Unsupported model extension.')
    const bytes = await readChecked(source, extension)
    if (!isCurrent()) throw new ModelError('Design model window closed.')
    const path = await saveModel(root, extension, bytes)
    return { ok: true, path, name: basename(source) }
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
