import { captureDesktopAnalytics } from '../product-analytics/report'
import { dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  randomBytes
} from 'node:crypto'
import {
  join
} from 'node:path'
import {
  mkdir,
  realpath,
  stat
} from 'node:fs/promises'
import {
  z
} from 'zod'
import type {
  ConversationWorkspaceCreateResult,
  WorkspaceCreationTimeEntry,
  WorkspacePickResult
} from '../../shared/kun-gui-api'
import {
  defaultPathSchema,
  rootPathSchema,
  skillGithubImportPayloadSchema,
  skillInstallCuratedPayloadSchema,
  skillListPayloadSchema,
  skillSaveFilePayloadSchema,
  workspaceCreationTimesPayloadSchema,
  workspaceRootSchema
} from './app-ipc-schemas'
import {
  NativeDialogCoordinator
} from '../native-dialog-coordinator'
import {
  expandHomePath,
  openPathWithShell
} from '../services/workspace-service'
import {
  importGithubSkillsToRoot
} from '../services/github-skill-import-service'
import {
  saveGuiSkillPackage
} from '../services/skill-save-service'
import {
  installCuratedSkillPackage
} from '../services/curated-skills'
import {
  formatSkillRootWriteError,
  isSkillRootPermissionError
} from '../services/skill-root-access'
import {
  listGuiSkillRoots,
  listGuiSkills
} from '../services/skill-service'
import type { RegisterAppIpcHandlersOptions } from './app-ipc-handler-options'
import { bundledSkillsDirectory } from '../bundled-skill-resources'
import { assertTrustedWorkbenchSender, parseIpcPayload, pathExists } from './app-ipc-handler-utils'
import { registerAppConfirmationIpcHandlers } from './register-app-confirmation-ipc'

export function registerAppWorkspaceIpcHandlers(options: RegisterAppIpcHandlersOptions): void {
  const { store, getMainWindow } = options
  const handleTrusted = <TArgs extends unknown[], TResult>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      assertTrustedWorkbenchSender(event, getMainWindow)
      return listener(event, ...(args as TArgs))
    })
  }
  const nativeDialogs = options.nativeDialogs ?? new NativeDialogCoordinator()
  registerAppConfirmationIpcHandlers(options, nativeDialogs)
  handleTrusted('workspace:pick-directory', async (event, defaultPath: unknown): Promise<WorkspacePickResult> => {
    const report = captureDesktopAnalytics(event)
    const normalizedDefaultPath = parseIpcPayload(
      'workspace:pick-directory',
      z.object({ defaultPath: defaultPathSchema }).strict(),
      { defaultPath }
    ).defaultPath
    const options: Electron.OpenDialogOptions = {
      title: 'Select working directory',
      defaultPath: normalizedDefaultPath,
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent']
    }
    const mainWindow = getMainWindow()
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    if (!result.canceled && result.filePaths[0]) report({ name: 'workspace_ready', properties: {} })
    const pickedPath = result.canceled ? null : (result.filePaths[0] ?? null)
    // Canonicalize so a symlinked folder cannot be added twice under two
    // spellings, and project identity matches the physical folder.
    const path = pickedPath ? await realpath(pickedPath).catch(() => pickedPath) : null
    return {
      canceled: result.canceled,
      path
    }
  })

  handleTrusted('workspace:directory-exists', async (_, workspaceRoot: unknown): Promise<boolean> => {
    const normalizedWorkspaceRoot = parseIpcPayload(
      'workspace:directory-exists',
      workspaceRootSchema,
      workspaceRoot
    )
    try {
      return (await stat(expandHomePath(normalizedWorkspaceRoot))).isDirectory()
    } catch {
      return false
    }
  })

  handleTrusted(
    'workspace:creation-times',
    async (_, payload: unknown): Promise<WorkspaceCreationTimeEntry[]> => {
      const request = parseIpcPayload(
        'workspace:creation-times',
        workspaceCreationTimesPayloadSchema,
        payload
      )
      return Promise.all(request.workspaceRoots.map(async (workspaceRoot) => {
        const target = expandHomePath(workspaceRoot)
        if (!target) return { path: workspaceRoot, createdAtMs: null }
        try {
          const stats = await stat(target)
          // Some Linux filesystems report no birthtime (0); fall back to mtime
          // so the sidebar still gets a usable creation ordering there.
          const createdAtMs = stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs
          return Number.isFinite(createdAtMs) && createdAtMs > 0
            ? { path: workspaceRoot, createdAtMs }
            : { path: workspaceRoot, createdAtMs: null }
        } catch {
          return { path: workspaceRoot, createdAtMs: null }
        }
      }))
    }
  )

  handleTrusted('file:pick-local-files', async (_, defaultPath: unknown) => {
    const normalizedDefaultPath = parseIpcPayload(
      'file:pick-local-files',
      z.object({ defaultPath: defaultPathSchema }).strict(),
      { defaultPath }
    ).defaultPath
    const options: Electron.OpenDialogOptions = {
      title: 'Add files to conversation',
      defaultPath: normalizedDefaultPath,
      properties: ['openFile', 'multiSelections', 'dontAddToRecent']
    }
    const mainWindow = getMainWindow()
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    return {
      canceled: result.canceled,
      paths: result.canceled ? [] : result.filePaths
    }
  })

  // 在对话工作目录根下创建一个 YYYYMMDD-HHmmss 时间戳子目录作为新对话的工作目录。
  handleTrusted(
    'conversation:create-workspace',
    async (_, payload: unknown): Promise<ConversationWorkspaceCreateResult> => {
      try {
        const request = parseIpcPayload(
          'conversation:create-workspace',
          z.object({ root: defaultPathSchema }).strict(),
          payload ?? {}
        )
        const settings = await store.load()
        const rawRoot = request.root ?? settings.conversationWorkspaceRoot ?? ''
        const root = expandHomePath(rawRoot)
        if (!root) {
          return { ok: false, path: '', error: 'conversation workspace root is empty' }
        }
        const stamp = new Date()
        const pad = (n: number): string => String(n).padStart(2, '0')
        const base =
          `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}` +
          `-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`
        // 同秒内连建两个对话会得到相同时间戳目录。冲突时追加随机后缀保证唯一。
        let workspacePath = join(root, base)
        let suffixAttempt = 0
        while (await pathExists(workspacePath)) {
          suffixAttempt += 1
          // 形如 20260626-153012-a3f9;重试到上限仍未解决就用毫秒兜底。
          const suffix = suffixAttempt <= 6
            ? randomBytes(2).toString('hex')
            : `${stamp.getMilliseconds()}${randomBytes(1).toString('hex')}`
          workspacePath = join(root, `${base}-${suffix}`)
        }
        // 用户显式创建对话时，补建其配置的根目录。不要在设置加载期间创建自定义
        // 路径，避免应用启动时意外恢复不可用的网络盘或已删除的目录。
        await mkdir(root, { recursive: true })
        await mkdir(workspacePath)
        return { ok: true, path: workspacePath }
      } catch (error) {
        return {
          ok: false,
          path: '',
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  const syncRuntimeSkillsAfterInstall = async (rootExistedBefore: boolean): Promise<void> => {
    try {
      if (!rootExistedBefore && typeof options.applySettingsPatch === 'function') {
        await options.applySettingsPatch({})
        return
      }
      if (typeof options.runtimeRequest === 'function') {
        await options.runtimeRequest('/v1/skills/refresh', 'POST')
      }
    } catch {
      // Runtime may not be running yet; the installed files are already on disk.
    }
  }

  handleTrusted(
    'skill:save-file',
    async (_, payload: unknown) => {
      const request = parseIpcPayload('skill:save-file', skillSaveFilePayloadSchema, payload)
      const expandedRoot = expandHomePath(request.rootPath)
      try {
        const rootExistedBefore = expandedRoot ? await pathExists(expandedRoot) : true
        const result = await saveGuiSkillPackage(request)
        await syncRuntimeSkillsAfterInstall(rootExistedBefore)
        return { ok: true as const, path: result.path }
      } catch (error) {
        if (isSkillRootPermissionError(error)) {
          return {
            ok: false as const,
            code: 'permission-denied' as const,
            message: formatSkillRootWriteError(expandedRoot || request.rootPath, error)
          }
        }
        return {
          ok: false as const,
          message: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  handleTrusted(
    'skill:install-curated',
    async (_, payload: unknown) => {
      const request = parseIpcPayload('skill:install-curated', skillInstallCuratedPayloadSchema, payload)
      const expandedRoot = expandHomePath(request.rootPath)
      try {
        const result = await installCuratedSkillPackage(request)
        await syncRuntimeSkillsAfterInstall(result.rootExistedBefore)
        return { ok: true as const, path: result.path }
      } catch (error) {
        if (isSkillRootPermissionError(error)) {
          return {
            ok: false as const,
            code: 'permission-denied' as const,
            message: formatSkillRootWriteError(expandedRoot || request.rootPath, error)
          }
        }
        return {
          ok: false as const,
          message: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  handleTrusted('skill:import-github', async (_, payload: unknown) => {
    const request = parseIpcPayload('skill:import-github', skillGithubImportPayloadSchema, payload)
    const expandedRoot = expandHomePath(request.rootPath)
    const rootExistedBefore = expandedRoot ? await pathExists(expandedRoot) : true
    const result = await importGithubSkillsToRoot(request)
    if (result.ok) await syncRuntimeSkillsAfterInstall(rootExistedBefore)
    return result
  })

  handleTrusted('skill:list', async (_, payload: unknown) => {
    const request = parseIpcPayload('skill:list', skillListPayloadSchema, payload)
    const settings = await store.load()
    return listGuiSkills(settings, request.workspaceRoot, bundledSkillsDirectory())
  })

  handleTrusted('skill:list-roots', async (_, payload: unknown) => {
    const request = parseIpcPayload('skill:list-roots', skillListPayloadSchema, payload)
    const settings = await store.load()
    return listGuiSkillRoots(settings, request.workspaceRoot)
  })

  handleTrusted('skill:open-root', async (_, rootPath: unknown) => {
    const normalizedRootPath = parseIpcPayload('skill:open-root', rootPathSchema, rootPath)
    const target = expandHomePath(normalizedRootPath)
    try {
      if (!target) {
        return { ok: false as const, message: 'Skill directory is required.' }
      }
      if (!(await pathExists(target))) {
        await mkdir(target, { recursive: true })
      }
      return openPathWithShell(target)
    } catch (error) {
      return {
        ok: false as const,
        message: isSkillRootPermissionError(error)
          ? formatSkillRootWriteError(target || normalizedRootPath, error)
          : error instanceof Error ? error.message : String(error)
      }
    }
  })

}
