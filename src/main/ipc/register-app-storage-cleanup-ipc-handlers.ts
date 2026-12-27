import { app, dialog, ipcMain, Notification, shell, type IpcMainInvokeEvent } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { resolveKunRuntimeSettings } from '../../shared/app-settings'
import { STORAGE_CLEANUP_MAX_DAYS, STORAGE_CLEANUP_MIN_DAYS } from '../../shared/storage-cleanup'
import { WORKSPACE_RULES, validWorkspaceRules } from '../../shared/workspace-cleanup'
import { workspaceCleanupHost } from './workspace-cleanup-host'
import { displayNotification } from '../notification-display'
import { formatBytes, StorageCleanupService } from '../services/storage-cleanup/service'
import { clearBrowserCachesOnly } from '../services/storage-cleanup/browser-caches'
import type { SlimPreviewCandidate, SlimRuntimeClient } from '../services/storage-cleanup/planner'
import type { RegisterAppIpcHandlersOptions } from './app-ipc-handler-options'
import { assertTrustedWorkbenchSender, parseIpcPayload } from './app-ipc-handler-utils'

export const STORAGE_CLEANUP_NOTICE_CLICKED_CHANNEL = 'storage-cleanup:notice-clicked'

const days = z.number().int().min(STORAGE_CLEANUP_MIN_DAYS).max(STORAGE_CLEANUP_MAX_DAYS)
const enableSchema = z.object({ olderThanDays: days })
const configPatchSchema = z.object({
  worktreeLimits: z.object({ maxWorktrees: z.number().int().min(1).max(1000), minFreeGiB: z.number().int().min(1).max(100) }).strict().optional(),
  olderThanDays: days.optional(),
  notifyBefore: z.boolean().optional(),
  trashDays: z.number().int().min(1).max(90).optional()
}).strict()
const workspaceRules = z.object({
  selected: z.array(z.enum(WORKSPACE_RULES)).min(1).max(WORKSPACE_RULES.length), idleDays: z.number().int(),
  retentionDays: z.number().int().optional(), lowGiB: z.number().int().optional(), intervalDays: z.number().int().optional(),
  caches: z.boolean().optional(), registrations: z.boolean().optional()
}).strict().refine(validWorkspaceRules)
const workspaceRun = z.object({
  previewId: z.string().uuid(), actionIds: z.array(z.string().uuid()).min(1).max(500), confirmed: z.literal(true), deleteMergedBranches: z.literal(true).optional()
}).strict()
const workspaceConfig = z.object({ rules: workspaceRules, confirmed: z.boolean() }).strict()
const previewSchema = z.object({ olderThanDays: days.optional() }).optional()
const runSchema = z.object({ olderThanDays: days, itemIds: z.array(z.string().min(1).max(600)).max(10_000) })
const runIdSchema = z.string().min(1).max(200)
const revealSchema = z.enum(['agentRuntimes', 'toolchains', 'avatar3d', 'indexDatabase', 'migrationBackups', 'dataRoot'])

let service: StorageCleanupService | null = null

/** Settings → Storage: usage scan, consented auto cleanup, trash and history. */
export function registerAppStorageCleanupIpcHandlers(options: RegisterAppIpcHandlersOptions): void {
  const request = async (path: string, body: unknown): Promise<unknown> => {
    const response = await options.runtimeRequest(path, 'POST', JSON.stringify(body), undefined, { priority: 'background' })
    if (!response.ok) throw new Error(`Kun runtime storage request failed (HTTP ${response.status}).`)
    return JSON.parse(response.body) as unknown
  }
  const runtime: SlimRuntimeClient = {
    preview: async (threadIds, idleBefore) =>
      ((await request('/v1/storage/threads/slim/preview', { threadIds, idleBefore })) as { candidates: SlimPreviewCandidate[] }).candidates,
    apply: async (threadIds, idleBefore) =>
      (await request('/v1/storage/threads/slim', { threadIds, idleBefore })) as Awaited<ReturnType<SlimRuntimeClient['apply']>>
  }
  const zh = async (): Promise<boolean> => String((await options.store.load()).locale ?? app.getLocale()).startsWith('zh')
  service?.stop()
  service = new StorageCleanupService({
    paths: async () => ({
      kunHome: join(homedir(), '.kun'),
      // Lazy: these modules boot app-wide state on import, which IPC tests do not provide.
      dataDir: (await import('../kun-process')).resolveKunDataDir(resolveKunRuntimeSettings(await options.store.load())),
      userData: app.getPath('userData')
    }),
    runtime,
    workspaceHost: workspaceCleanupHost(options),
    workspaceNotice: async (free, estimate) => {
      if (!Notification.isSupported()) return
      const chinese = await zh()
      const notification = new Notification({
        title: chinese ? `任务工作区磁盘剩余 ${formatBytes(free)}` : `Worktree drive: ${formatBytes(free)} free`,
        body: chinese ? `预计可清理 ${formatBytes(estimate)}。点按检查任务工作区和构建缓存。`
          : `Up to ${formatBytes(estimate)} reclaimable. Click to review worktrees and build caches.`
      })
      notification.on('click', () => {
        void import('../main-tray').then(tray => {
          tray.revealMainWindow()
          options.getMainWindow()?.webContents.send(STORAGE_CLEANUP_NOTICE_CLICKED_CHANNEL)
        })
      })
      await displayNotification(notification)
    },
    clearBrowserCaches: async () => { await clearBrowserCachesOnly(false) },
    notify: ({ bytes, olderThanDays }) => {
      if (!Notification.isSupported()) return
      void Promise.all([zh(), import('../app-icon'), import('../main-app-context'), import('../main-tray')]).then(([chinese, icons, context, tray]) => {
        const notification = new Notification({
          title: chinese ? `明天将自动清理 ${formatBytes(bytes)}` : `Kun will clean ${formatBytes(bytes)} tomorrow`,
          body: chinese
            ? `${olderThanDays} 天没更新的旧会话会被瘦身，对话本身保留。点按查看清单或跳过本次。`
            : `Conversations idle for ${olderThanDays} days will be slimmed; their messages stay. Click to review or skip.`,
          ...icons.notificationIconOptions(context.appIcon)
        })
        notification.on('click', () => {
          tray.revealMainWindow()
          const window = options.getMainWindow()
          if (window && !window.isDestroyed()) window.webContents.send(STORAGE_CLEANUP_NOTICE_CLICKED_CHANNEL)
        })
        return displayNotification(notification)
      })
    }
  })
  const cleanup = service
  const handleTrusted = <TArgs extends unknown[], TResult>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      assertTrustedWorkbenchSender(event, options.getMainWindow)
      return listener(event, ...(args as TArgs))
    })
  }

  handleTrusted('storage-cleanup:status', () => cleanup.status())
  handleTrusted('storage-cleanup:scan', () => cleanup.scan())
  handleTrusted('storage-cleanup:enable', (_, payload: unknown) =>
    cleanup.enable(parseIpcPayload('storage-cleanup:enable', enableSchema, payload).olderThanDays))
  handleTrusted('storage-cleanup:disable', () => cleanup.disable())
  handleTrusted('storage-cleanup:update-config', (_, payload: unknown) =>
    cleanup.updateConfig(parseIpcPayload('storage-cleanup:update-config', configPatchSchema, payload)))
  handleTrusted('storage-cleanup:preview-workspaces', (_, payload: unknown) =>
    cleanup.previewWorkspaces(parseIpcPayload('storage-cleanup:preview-workspaces', workspaceRules, payload)))
  handleTrusted('storage-cleanup:run-workspaces', (event, payload: unknown) => {
    if (event.sender !== options.getMainWindow()?.webContents) throw new Error('Requires the main workbench window.')
    return cleanup.runWorkspaces(parseIpcPayload('storage-cleanup:run-workspaces', workspaceRun, payload))
  })
  handleTrusted('storage-cleanup:save-workspaces', (event, payload: unknown) => {
    if (event.sender !== options.getMainWindow()?.webContents) throw new Error('Requires the main workbench window.')
    const { rules, confirmed } = parseIpcPayload('storage-cleanup:save-workspaces', workspaceConfig, payload)
    return cleanup.saveWorkspaceCleanup(rules, confirmed)
  })
  handleTrusted('storage-cleanup:preview', (_, payload: unknown) =>
    cleanup.preview(parseIpcPayload('storage-cleanup:preview', previewSchema, payload)?.olderThanDays))
  handleTrusted('storage-cleanup:run', (_, payload: unknown) => {
    const input = parseIpcPayload('storage-cleanup:run', runSchema, payload)
    return cleanup.run(input.olderThanDays, input.itemIds)
  })
  handleTrusted('storage-cleanup:clear-caches', () => cleanup.clearCaches())
  handleTrusted('storage-cleanup:remove-migration-backups', () => cleanup.removeMigrationBackups())
  handleTrusted('storage-cleanup:skip-pending', () => cleanup.skipPendingRun())
  handleTrusted('storage-cleanup:history', () => cleanup.history())
  handleTrusted('storage-cleanup:restore-trash-run', async (event, payload: unknown) => {
    const input = parseIpcPayload('storage-cleanup:restore-trash-run', z.union([runIdSchema,
      z.object({ runId: z.string().regex(/^workspace-[a-f0-9-]{36}$/), alternate: z.literal(true) }).strict()]), payload)
    if (typeof input === 'string') return cleanup.restoreTrashRun(input)
    // Never accept a destination path from renderer code.
    const win = options.getMainWindow()
    if (!win || event.sender !== win.webContents) throw new Error('Requires the main workbench window.')
    const chosen = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
    if (chosen.canceled || !chosen.filePaths[0]) return { restored: 0, kept: 0, failures: [], trash: (await cleanup.status()).trash }
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    return cleanup.restoreTrashRun(input.runId, chosen.filePaths[0])
  })
  handleTrusted('storage-cleanup:empty-trash', () => cleanup.emptyTrash())
  handleTrusted('storage-cleanup:reveal', async (_, payload: unknown) => {
    const target = parseIpcPayload('storage-cleanup:reveal', revealSchema, payload)
    const paths = await cleanup.dataPaths()
    const locations: Record<typeof target, string> = {
      dataRoot: paths.kunHome,
      agentRuntimes: join(paths.kunHome, 'agents'),
      toolchains: join(paths.kunHome, 'toolchains'),
      avatar3d: join(paths.kunHome, '3d-source'),
      indexDatabase: join(paths.dataDir, 'index.sqlite3'),
      migrationBackups: paths.dataDir
    }
    shell.showItemInFolder(locations[target])
  })
  cleanup.start()
  app?.once?.('before-quit', () => cleanup.stop())
}
