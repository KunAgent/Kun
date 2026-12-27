import {
  lstat,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  unlink
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type {
  WorkspaceEntryDeletePayload,
  WorkspaceEntryDeleteResult,
  WorkspaceEntryRenamePayload,
  WorkspaceEntryRenameResult,
  WorkspaceFileResolveResult,
  WorkspaceFileTarget
} from '../../shared/workspace-file'
import {
  canonicalPath,
  expandHomePath,
  normalizeUserPath,
  resolveOpenTargetPath,
  resolveTargetPathWithinWorkspace,
  validateEntryName
} from './workspace-paths'

export async function renameWorkspaceEntry(
  payload: WorkspaceEntryRenamePayload
): Promise<WorkspaceEntryRenameResult> {
  try {
    const sourcePath = await resolveTargetPathWithinWorkspace(payload.path, payload.workspaceRoot)
    const sourceInfo = await stat(sourcePath)
    const nextName = validateEntryName(payload.newName)
    // Resolve/check the parent, not the leaf: realpath of an existing leaf can
    // erase a requested case-only rename on a case-insensitive filesystem.
    const targetParent = await resolveTargetPathWithinWorkspace(await canonicalPath(dirname(sourcePath)), payload.workspaceRoot)
    const targetPath = join(targetParent, nextName)
    if (basename(sourcePath) === nextName) {
      return {
        ok: true,
        path: targetPath,
        previousPath: sourcePath,
        renamedAt: new Date().toISOString()
      }
    }
    const targetInfo = await lstat(targetPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (targetInfo) {
      // Matching inode alone is insufficient: another spelling may be a distinct
      // hard link (or a symlink to this source). Only a non-exact directory lookup
      // of the source's own case-folded name is a case-only rename.
      const caseAlias = !targetInfo.isSymbolicLink() &&
        sourceInfo.dev === targetInfo.dev && sourceInfo.ino === targetInfo.ino &&
        basename(sourcePath).toLowerCase() === nextName.toLowerCase() &&
        !(await readdir(targetParent)).includes(nextName)
      if (!caseAlias) {
        return { ok: false, message: 'A file or directory with that name already exists.' }
      }
    }
    await rename(sourcePath, targetPath)
    return {
      ok: true,
      path: targetPath,
      previousPath: sourcePath,
      renamedAt: new Date().toISOString()
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

function isPathWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export async function deleteWorkspaceEntry(
  payload: WorkspaceEntryDeletePayload
): Promise<WorkspaceEntryDeleteResult> {
  try {
    const value = normalizeUserPath(payload.path)
    if (!value) {
      return { ok: false, message: 'File path is required.' }
    }
    const expanded = expandHomePath(value)
    const rawWorkspace = payload.workspaceRoot?.trim()
    let targetPath: string
    if (rawWorkspace) {
      const resolvedWorkspace = resolve(expandHomePath(rawWorkspace))
      const workspacePath = await realpath(resolvedWorkspace)
      const direct = isAbsolute(expanded) ? resolve(expanded) : resolve(workspacePath, expanded)
      if (direct === resolvedWorkspace || direct === workspacePath) {
        return { ok: false, message: 'Deleting the workspace root is not supported.' }
      }
      const parentDir = dirname(direct)
      const realParent = await realpath(parentDir)
      targetPath = parentDir === direct ? realParent : join(realParent, basename(direct))
      if (targetPath === workspacePath) {
        return { ok: false, message: 'Deleting the workspace root is not supported.' }
      }
      if (!isPathWithinRoot(workspacePath, realParent)) {
        if (realParent === dirname(workspacePath)) {
          const leafInfo = await lstat(targetPath).catch(() => null)
          if (leafInfo && !leafInfo.isSymbolicLink() && (await realpath(targetPath)) === workspacePath) {
            return { ok: false, message: 'Deleting the workspace root is not supported.' }
          }
        }
        return { ok: false, message: 'Path must stay within the selected workspace.' }
      }
    } else {
      const direct = resolve(expanded)
      const parentDir = dirname(direct)
      const realParent = await realpath(parentDir)
      targetPath = parentDir === direct ? realParent : join(realParent, basename(direct))
    }

    const info = await lstat(targetPath)
    if (payload.expectedMtimeMs !== undefined && (!info.isFile() || info.mtimeMs !== payload.expectedMtimeMs)) {
      return { ok: false, message: 'The file changed before cleanup. It was not deleted.' }
    }
    if (info.isSymbolicLink()) {
      await unlink(targetPath)
    } else if (info.isDirectory()) {
      await rm(targetPath, { recursive: true })
    } else {
      await unlink(targetPath)
    }
    return {
      ok: true,
      path: targetPath,
      deletedAt: new Date().toISOString()
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function resolveWorkspaceFile(
  payload: WorkspaceFileTarget
): Promise<WorkspaceFileResolveResult> {
  try {
    const normalizedPath = normalizeUserPath(payload.path)
    const expandedPath = expandHomePath(normalizedPath)
    if (!isAbsolute(expandedPath) && !payload.workspaceRoot?.trim()) {
      return {
        ok: false,
        message: 'Workspace root is required to resolve a relative file path.'
      }
    }

    const targetPath = await resolveOpenTargetPath(payload.path, payload.workspaceRoot, {
      allowBasenameFallback: false
    })
    const info = await stat(targetPath)
    if (!info.isFile()) {
      return { ok: false, message: 'Path must point to a regular workspace file.' }
    }
    return { ok: true, path: targetPath }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
