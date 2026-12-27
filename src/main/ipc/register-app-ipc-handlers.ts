import { attachTodoAccount } from '../daily-notes/account-sync'
import { registerProductAnalytics } from '../product-analytics/register'
import { registerMobileLink } from '../mobile-link/register'
import { registerAssistantMailbox } from '../assistant-mailbox/register'
import { registerKunArtIpc } from './register-kun-art-ipc'
import { ipcMain } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { registerBuiltinGitHubMcpAuthorizationIpc } from '../github-mcp-authorization-ipc'
import { ensureBundledSkills } from '../skill-bundled'
import type { RegisterAppIpcHandlersOptions } from './app-ipc-handler-options'
import { registerLazyIpcGroup } from './lazy-ipc-group'
import { scheduleStorageCleanupAutostart } from './storage-cleanup-autostart'
import { registerAppContentIpcHandlers } from './register-app-content-ipc-handlers'
import { registerAppFileIpcHandlers } from './register-app-file-ipc-handlers'
import { registerAppGitIpcHandlers } from './register-app-git-ipc-handlers'
import { registerAppKunConfigIpcHandlers } from './register-app-kun-config-ipc-handlers'
import { registerAppRuntimeIpcHandlers } from './register-app-runtime-ipc-handlers'
import { registerAppSettingsIpcHandlers } from './register-app-settings-ipc-handlers'
import { registerAppWorkspaceIpcHandlers } from './register-app-workspace-ipc-handlers'
import { configureRuntimeModelExecutor } from '../services/runtime-model-requests'
import { registerAgentIntegrationIpcHandlers } from './register-agent-integration-ipc-handlers'
import { registerKunAccountIpc } from './register-kun-account-ipc'
import { registerSystemResourcesIpc } from './register-system-resources-ipc'
import { registerAppSandboxIpcHandlers } from '../app-sandbox/app-sandbox-host'
import { registerAppColabIpcHandlers } from './register-app-colab-ipc-handlers'

const MARKET_CHANNELS = [
  'market:list-sources', 'market:get-catalog', 'market:install-skill', 'market:plan-mcp-install'
] as const
const UI_PLUGIN_CHANNELS = [
  'ui-plugin:list', 'ui-plugin:install', 'ui-plugin:remove', 'ui-plugin:load',
  'ui-plugin:theme:activate', 'ui-plugin:theme:deactivate'
] as const
const GIT_COMMIT_CHANNELS = [
  'git:writing-version', 'git:working-state', 'git:branch-comparison', 'git:file-diff', 'git:stage',
  'git:unstage', 'git:discard', 'git:commit', 'git:push', 'git:commit-message'
] as const
const GIT_TURN_UNDO_CHANNELS = [
  'git:turn-undo:preflight', 'git:turn-undo:undo', 'git:turn-undo:reapply', 'git:turn-undo:status'
] as const
const STORAGE_CLEANUP_CHANNELS = [
  'storage-cleanup:status', 'storage-cleanup:scan', 'storage-cleanup:enable', 'storage-cleanup:disable',
  'storage-cleanup:update-config', 'storage-cleanup:preview', 'storage-cleanup:run',
  'storage-cleanup:clear-caches', 'storage-cleanup:remove-migration-backups',
  'storage-cleanup:skip-pending', 'storage-cleanup:history', 'storage-cleanup:restore-trash-run',
  'storage-cleanup:empty-trash', 'storage-cleanup:reveal',
  'storage-cleanup:preview-workspaces', 'storage-cleanup:save-workspaces', 'storage-cleanup:run-workspaces'
] as const
const LATEX_CHANNELS = [
  'latex:toolchain-status', 'latex:install-tools', 'latex:cancel-tool-install',
  'latex:choose-tool-directory', 'latex:read-project', 'latex:configure', 'latex:create',
  'latex:import', 'latex:read-source', 'latex:save', 'latex:detect-tools', 'latex:pick-tools',
  'latex:build', 'latex:abort-build', 'latex:read-pdf', 'latex:sync', 'latex:propose-fix',
  'latex:export'
] as const
const PAPER_CHANNELS = [
  'paper:import', 'paper:import-batch', 'paper:read-unit', 'paper:list-units',
  'paper:fetch-cool-notes', 'paper:preprocess', 'paper:record-interpretation', 'paper:cancel'
] as const
const PAPER_LIBRARY_CHANNELS = [
  'paper-library:list', 'paper-library:detect', 'paper-library:update-meta',
  'paper-library:create-group', 'paper-library:move-to-group', 'paper-library:trash',
  'paper-library:download-pdf', 'paper-library:reading-activity',
  'paper-library:local-state-read', 'paper-library:local-state-write'
] as const
const PAPER_WORKSPACE_CHANNELS = ['paper-workspace:ensure'] as const
const PAPER_READER_CHANNELS = [
  'paper-reader:marks-read', 'paper-reader:marks-write', 'paper-reader:save-visual-mark',
  'paper-reader:translate-selection', 'paper-reader:translate-document',
  'paper-reader:translate-blocks', 'paper-reader:references',
  'paper-library:export-bibtex', 'paper-library:import-bibtex',
  'paper-discover:search-title', 'paper-discover:resolve-doi', 'paper-discover:url-meta',
  'paper-discover:identify-pdf', 'paper-discover:feed', 'paper-discover:arxiv-today',
  'paper-discover:venue', 'paper-discover:venue-catalog', 'paper-discover:search',
  'paper-discover:test-source', 'paper-discover:paper-detail'
] as const
const PAPER_EVIDENCE_CHANNELS = [
  'paper-evidence:read', 'paper-evidence:material', 'paper-evidence:source',
  'paper-evidence:promote', 'paper-evidence:update', 'paper-matrices:read',
  'paper-matrices:create', 'paper-matrices:update'
] as const

export function registerAppIpcHandlers(options: RegisterAppIpcHandlersOptions): void {
  const accountAccess = registerKunAccountIpc(options.getMainWindow, (path, method, body) =>
    options.runtimeRequest(path, method, body, undefined, { priority: 'background' }))
  attachTodoAccount(accountAccess)
  registerProductAnalytics(options, accountAccess)
  registerMobileLink(options, accountAccess)
  registerAssistantMailbox(options, accountAccess)
  registerKunArtIpc(options.getMainWindow, (path, method, body) =>
    options.runtimeRequest(path, method, body, undefined, { priority: 'background' }), accountAccess)
  configureRuntimeModelExecutor(async (input, request) => {
    // Closing the HTTP request aborts the Runtime's provider stream, so a caller's cancel reaches the provider.
    const timeout = AbortSignal.timeout((input.timeoutMs ?? 30_000) + 5_000)
    const response = await options.runtimeRequest('/v1/model-requests', 'POST', JSON.stringify(input), undefined,
      { signal: request?.signal ? AbortSignal.any([request.signal, timeout]) : timeout, priority: 'background' })
    if (!response.ok) return { ok: false, message: `Model runtime request failed (HTTP ${response.status}). Check provider configuration.` }
    const value = JSON.parse(response.body) as { ok?: unknown; text?: unknown; message?: unknown }
    return value.ok === true && typeof value.text === 'string' ? { ok: true, text: value.text }
      : { ok: false, message: typeof value.message === 'string' ? value.message : 'The model request could not be completed.' }
  })
  // Keep domain registration calls in the original channel order.
  void ensureBundledSkills(join(homedir(), '.kun'))
  registerAppSettingsIpcHandlers(options)
  registerBuiltinGitHubMcpAuthorizationIpc({
    ipcMain,
    getMainWindow: options.getMainWindow,
    getSettings: () => options.store.load(),
    applySettingsPatch: options.applySettingsPatch
  })
  registerAppRuntimeIpcHandlers(options)
  registerAgentIntegrationIpcHandlers(options)
  registerAppWorkspaceIpcHandlers(options)
  registerLazyIpcGroup({
    ipcMain,
    channels: MARKET_CHANNELS,
    register: async () => {
      const { registerAppMarketIpcHandlers } = await import('./register-app-market-ipc-handlers')
      registerAppMarketIpcHandlers({ account: accountAccess, getMainWindow: options.getMainWindow })
    }
  })
  registerLazyIpcGroup({
    ipcMain,
    channels: UI_PLUGIN_CHANNELS,
    register: async () => {
      const { registerAppUiPluginIpcHandlers } = await import('./register-app-ui-plugin-ipc-handlers')
      registerAppUiPluginIpcHandlers(options)
    }
  })
  registerAppKunConfigIpcHandlers(options)
  registerAppGitIpcHandlers(options)
  registerLazyIpcGroup({
    ipcMain,
    channels: GIT_COMMIT_CHANNELS,
    register: async () => {
      const { registerAppGitCommitIpcHandlers } = await import('./register-app-git-commit-ipc-handlers')
      registerAppGitCommitIpcHandlers(options)
    }
  })
  registerLazyIpcGroup({
    ipcMain,
    channels: GIT_TURN_UNDO_CHANNELS,
    register: async () => {
      const { registerAppGitTurnUndoIpcHandlers } = await import('./register-app-git-turn-undo-ipc-handlers')
      registerAppGitTurnUndoIpcHandlers(options)
    }
  })
  const storageCleanupGroup = registerLazyIpcGroup({
    ipcMain,
    channels: STORAGE_CLEANUP_CHANNELS,
    register: async () => {
      const { registerAppStorageCleanupIpcHandlers } = await import('./register-app-storage-cleanup-ipc-handlers')
      registerAppStorageCleanupIpcHandlers(options)
    }
  })
  scheduleStorageCleanupAutostart({
    ensureLoaded: () => storageCleanupGroup.ensureLoaded()
  })
  registerSystemResourcesIpc(options.getMainWindow)
  registerAppFileIpcHandlers(options)
  registerLazyIpcGroup({
    ipcMain,
    channels: LATEX_CHANNELS,
    register: async () => {
      const { registerAppLatexIpcHandlers } = await import('./register-app-latex-ipc-handlers')
      registerAppLatexIpcHandlers(options)
    }
  })
  registerLazyIpcGroup({
    ipcMain,
    channels: PAPER_CHANNELS,
    register: async () => {
      const { registerAppPaperIpcHandlers } = await import('./register-app-paper-ipc-handlers')
      registerAppPaperIpcHandlers(options)
    }
  })
  registerLazyIpcGroup({
    ipcMain,
    channels: PAPER_LIBRARY_CHANNELS,
    register: async () => {
      const { registerAppPaperLibraryIpcHandlers } = await import('./register-app-paper-library-ipc-handlers')
      registerAppPaperLibraryIpcHandlers(options)
    }
  })
  registerLazyIpcGroup({
    ipcMain,
    channels: PAPER_WORKSPACE_CHANNELS,
    register: async () => {
      const { registerAppPaperWorkspaceIpcHandlers } = await import('./register-app-paper-workspace-ipc-handlers')
      registerAppPaperWorkspaceIpcHandlers(options)
    }
  })
  registerLazyIpcGroup({
    ipcMain,
    channels: PAPER_READER_CHANNELS,
    register: async () => {
      const { registerAppPaperReaderIpcHandlers } = await import('./register-app-paper-reader-ipc-handlers')
      registerAppPaperReaderIpcHandlers(options)
    }
  })
  registerLazyIpcGroup({
    ipcMain,
    channels: PAPER_EVIDENCE_CHANNELS,
    register: async () => {
      const { registerAppPaperEvidenceIpcHandlers } = await import('./register-app-paper-evidence-ipc-handlers')
      registerAppPaperEvidenceIpcHandlers(options)
    }
  })
  registerAppContentIpcHandlers(options)
  registerAppColabIpcHandlers(options)
  registerAppSandboxIpcHandlers({
    getMainWindow: options.getMainWindow,
    runtimeRequest: (path, method, body) => options.runtimeRequest(path, method, body)
  })
}
