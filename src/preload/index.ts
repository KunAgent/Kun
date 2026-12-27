import { productAnalyticsApi } from './product-analytics'
import { USER_ATTENTION_CHANNEL, WORKBOARD_COMPLETION_ATTENTION_CHANNEL } from '../shared/user-attention'
import { mobileLink } from './mobile-link'
import { assistantMailboxApi } from './assistant-mailbox'
import { subscriptionPreloadApi } from './subscription-bridge'
import { kunArtApi } from './kun-art'
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import type { KunGuiApi } from '../shared/kun-gui-api'
import { providerBridge } from './provider-bridge'
import type { ProviderMutationFlushRequestHandler } from '../shared/provider-mutation-barrier'
import { normalizeDesktopTitleBarMode } from '../shared/desktop-title-bar'
import { registerExtensionContentScriptPreload } from './extension-content-script'
import { parseAppEnvironment } from './app-environment'
import { createDesktopStartupPreloadApi } from './startup-state'
import { createStorageRelocationWorkbenchApi } from './storage-relocation-workbench'
import { createStorageCleanupApi } from './storage-cleanup-api'
import { exposeKundiveLauncher } from './kundive-launcher'
import { createGitHubMcpAuthorizationPreloadApi } from './github-mcp-authorization'
import { createDataMigrationPreloadApi } from './data-migration'
import { getWorkspaceCreationTimes } from './workspace-creation-times'
import { runtimeRequestPreloadApi } from './runtime-request'
import { quotaReminderPreloadApi } from './quota-reminder-bridge'
import { worktreePreloadApi } from './worktree-bridge'
import { gitTurnUndoPreloadApi } from './git-turn-undo-api'
import { sanottsSpeechBridge } from './sanotts-speech-bridge'
import { writeBridge } from './write-bridge'
import { latexApi } from './latex-api'
import { onIpcEvent } from './ipc-event'
import { paperApi } from './paper-api'
import { petsPreloadApi } from './pets-bridge'
import { marketApi } from './market-api'
import { colabApi } from './colab-api'
import { gitCommitApi } from './git-commit-api'
import { terminalDockApi } from './terminal-dock-api'
import { kunAccountApi } from './kun-account'
import { appSandboxPreloadApi } from './app-sandbox-api'
import { browserUsePreloadApi } from './browser-use-api'
import { DEV_PREVIEW_COOKIE_MENU_CHANNEL } from '../shared/dev-preview-cookies'
import { dailyNotesWorkbenchApi } from './daily-notes-workbench-api'
registerExtensionContentScriptPreload({ contextBridge, ipcRenderer, webFrame })
// The preload runs sandboxed (webPreferences.sandbox = true), so it cannot
// require node built-ins like node:os. The home dir is passed in from the main
// process via additionalArguments and read off process.argv instead.
const HOME_DIR_ARG = '--kun-home-dir='
const homeDirFromArgs = process.argv.find((arg) => arg.startsWith(HOME_DIR_ARG))?.slice(HOME_DIR_ARG.length) ?? ''
const APP_ENVIRONMENT_ARG = '--kun-app-environment='
const appEnvironment = parseAppEnvironment(process.argv
  .find((arg) => arg.startsWith(APP_ENVIRONMENT_ARG))?.slice(APP_ENVIRONMENT_ARG.length))
const DESKTOP_TITLE_BAR_MODE_ARG = '--kun-desktop-title-bar-mode='
const desktopTitleBarMode = normalizeDesktopTitleBarMode(
  process.platform, // Per-window additionalArguments are appended; prefer the last occurrence.
  [...process.argv]
    .reverse()
    .find((arg) => arg.startsWith(DESKTOP_TITLE_BAR_MODE_ARG))
    ?.slice(DESKTOP_TITLE_BAR_MODE_ARG.length)
)

const api = {
  mobileLink,
  assistantMailbox: assistantMailboxApi,
  productAnalytics: productAnalyticsApi,
  kunAccount: kunAccountApi,
  kunArt: kunArtApi,
  platform: process.platform,
  desktopTitleBarMode,
  homeDir: homeDirFromArgs,
  appEnvironment,
  startup: createDesktopStartupPreloadApi(),
  storageRelocation: createStorageRelocationWorkbenchApi(),
  storageCleanup: createStorageCleanupApi(),
  getSystemResources: (drives) => ipcRenderer.invoke('system-resources:get', drives),
  listSystemDrives: () => ipcRenderer.invoke('system-resources:list-drives'),
  sharedClientState: {
    read: () => ipcRenderer.invoke('shared-client-state:get'),
    write: (expectedRevision, entries) =>
      ipcRenderer.invoke('shared-client-state:put', { expectedRevision, entries })
  },
  uninstall: {
    getStatus: () => ipcRenderer.invoke('uninstall:status'),
    perform: (options) => ipcRenderer.invoke('uninstall:perform', options)
  },
  runtimeDataRecovery: {
    getStatus: () => ipcRenderer.invoke('runtime-data-recovery:status'),
    execute: (input) => ipcRenderer.invoke('runtime-data-recovery:execute', input)
  },
  dataMigration: createDataMigrationPreloadApi(),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  getAdeCollaborationSettings: () => ipcRenderer.invoke('settings:ade-collaboration:get'),
  getAdeProjectDefaults: (request) => ipcRenderer.invoke('settings:ade-project-defaults:get', request),
  openSettingsConfigFile: () => ipcRenderer.invoke('settings:open-config-file'),
  revealModelProviderCredential: (providerId) =>
    ipcRenderer.invoke('model-provider:credential:reveal', { providerId }),
  resetUnreadableCredentials: () => ipcRenderer.invoke('credentials:reset-unreadable'),
  cliInstallStatus: () => ipcRenderer.invoke('cli-install:status'),
  cliInstallAction: (action) => ipcRenderer.invoke('cli-install:action', action),
  ...subscriptionPreloadApi,
  setSettings: (partial) =>
    ipcRenderer.invoke('settings:set', partial),
  saveAdeCollaborationSettings: (request) =>
    ipcRenderer.invoke('settings:ade-collaboration:save', request),
  saveAdeProjectDefaults: (request) => ipcRenderer.invoke('settings:ade-project-defaults:save', request),
  saveSettingsSilent: (partial) =>
    ipcRenderer.invoke('settings:save-silent', partial),
  ...runtimeRequestPreloadApi,
  ...quotaReminderPreloadApi,
  setKunDailyPolicy: (request) => ipcRenderer.invoke('room:daily:policy', request),
  setRoomPermissions: (request) => ipcRenderer.invoke('room:permissions:set', request),
  gatewayLaunchProfile: (request) => ipcRenderer.invoke('gateway:launch-profile', request),
  gatewayClients: (request) => ipcRenderer.invoke('gateway:clients', request),
  agentWiring: (request) => ipcRenderer.invoke('agent-wiring', request),
  openGatewayMiddlewareFolder: () => ipcRenderer.invoke('gateway-middleware:open-dir'),
  gatewayCredential: (action) => ipcRenderer.invoke('gateway:credential', action),
  getRuntimeSettingsSyncStatus: () =>
    ipcRenderer.invoke('runtime:settings-sync-status:get'),
  uploadRuntimeImageAttachment: (request) =>
    ipcRenderer.invoke('runtime:attachment:upload-image', request),
  uploadRuntimeDocumentAttachment: (request) => ipcRenderer.invoke('runtime:attachment:upload-document', request),
  captureDevPreviewRegion: (request) =>
    ipcRenderer.invoke('dev-preview:capture-region', request),
  openDevPreviewCookieMenu: (request) =>
    ipcRenderer.invoke(DEV_PREVIEW_COOKIE_MENU_CHANNEL, request),
  readLocalOfficeDocument: (options) => ipcRenderer.invoke('file:read-local-office-document', options),
  readWorkspaceOfficePreview: (options) => ipcRenderer.invoke('file:read-workspace-office-preview', options),
  readWorkspaceOfficeSemantic: (options) => ipcRenderer.invoke('file:read-workspace-office-semantic', options),
  saveWorkspaceSpreadsheet: (payload) => ipcRenderer.invoke('file:save-workspace-spreadsheet', payload),
  convertWorkspaceSpreadsheet: (payload) => ipcRenderer.invoke('file:convert-workspace-spreadsheet', payload),
  recordOfficeVersion: (payload) => ipcRenderer.invoke('file:office-version-record', payload),
  listOfficeVersions: (payload) => ipcRenderer.invoke('file:office-version-list', payload),
  readOfficeVersion: (payload) => ipcRenderer.invoke('file:office-version-read', payload),
  restoreOfficeVersion: (payload) => ipcRenderer.invoke('file:office-version-restore', payload),
  renderArtifactThumbnail: (request) => ipcRenderer.invoke('artifacts:render-thumbnail', request),
  resolveKunApproval: (request) => ipcRenderer.invoke('approval:decide', request),
  restartRuntime: () => ipcRenderer.invoke('runtime:restart'),
  restartKunServe: () => ipcRenderer.invoke('runtime:restart-serve'),
  fetchUpstreamModels: () => ipcRenderer.invoke('upstream:models'),
  ...providerBridge,
  learningObserver: {
    observe: (input) => ipcRenderer.invoke('learning:observe', input),
    cancel: (requestId) => ipcRenderer.invoke('learning:cancel', requestId)
  },
  chatTranslation: {
    translate: (payload) => ipcRenderer.invoke('chat:translate', payload),
    cancel: (payload) => ipcRenderer.invoke('chat:translate-cancel', payload)
  },
  composerPrediction: {
    predict: (payload) => ipcRenderer.invoke('composer:predict', payload),
    cancel: (payload) => ipcRenderer.invoke('composer:predict-cancel', payload)
  },
  optimizePrompt: (payload) => ipcRenderer.invoke('prompt:optimize', payload),
  cancelPromptOptimization: (payload) => ipcRenderer.invoke('prompt:optimize-cancel', payload),
  getClawStatus: () => ipcRenderer.invoke('claw:status'),
  runClawTask: (taskId) => ipcRenderer.invoke('claw:task:run', taskId),
  getScheduleStatus: () => ipcRenderer.invoke('schedule:status'),
  onScheduleStatusChanged: (handler) => {
    const wrapped = (_: Electron.IpcRendererEvent, payload: Parameters<typeof handler>[0]) => handler(payload)
    ipcRenderer.on('schedule:status-changed', wrapped); return () => ipcRenderer.removeListener('schedule:status-changed', wrapped)
  },
  createScheduleTask: (payload) => ipcRenderer.invoke('schedule:task:create', payload),
  updateScheduleTask: (payload) => ipcRenderer.invoke('schedule:task:update', payload),
  bulkScheduleTasks: (payload) => ipcRenderer.invoke('schedule:tasks:bulk', payload),
  deleteScheduleTask: (taskId) => ipcRenderer.invoke('schedule:task:delete', taskId),
  runScheduleTask: (taskId) =>
    ipcRenderer.invoke('schedule:task:run', taskId),
  getDaemonStatus: () => ipcRenderer.invoke('daemon:status'),
  restartDaemon: (daemonId) => ipcRenderer.invoke('daemon:restart', daemonId),
  readDaemonLogs: (payload) => ipcRenderer.invoke('daemon:logs', payload),
  getWorkflowStatus: () => ipcRenderer.invoke('workflow:status'),
  runWorkflow: (workflowId, input) => ipcRenderer.invoke('workflow:run', workflowId, input),
  stopWorkflow: (workflowId) => ipcRenderer.invoke('workflow:stop', workflowId),
  runWorkflowNode: (workflowId, nodeId) =>
    ipcRenderer.invoke('workflow:node:run', { workflowId, nodeId }),
  testWorkflowNode: (workflowId, nodeId, mockJson) =>
    ipcRenderer.invoke('workflow:node:test', { workflowId, nodeId, mockJson }),
  resolveWorkflowApproval: (token, decision) =>
    ipcRenderer.invoke('workflow:approval:resolve', { token, decision }),
  checkWorkflowCode: (language, code) => ipcRenderer.invoke('workflow:code:check', { language, code }),
  personalAgentIm: (request) => ipcRenderer.invoke('personal-agent:im', request),
  startClawImInstallQr: (provider, options) =>
    ipcRenderer.invoke('claw:im-install:qrcode', { provider, isLark: options?.isLark }),
  pollClawImInstall: (provider, deviceCode) =>
    ipcRenderer.invoke('claw:im-install:poll', { provider, deviceCode }),
  connectTelegramBot: (botToken, allowedChatIds, proxy) =>
    ipcRenderer.invoke('claw:im-install:telegram-token', { botToken, allowedChatIds, proxy }),
  startCodexAuth: (selection) =>
    ipcRenderer.invoke('codex:auth:start', selection),
  pollCodexAuth: (deviceCode, userCode, selection) =>
    ipcRenderer.invoke('codex:auth:poll', { deviceCode, userCode, ...selection }),
  startCodexBrowserAuth: (selection) =>
    ipcRenderer.invoke('codex:auth:browser', selection),
  startGrokBrowserAuth: (selection) =>
    ipcRenderer.invoke('grok:auth:browser', selection),
  submitGrokBrowserAuthCode: (code) =>
    ipcRenderer.invoke('grok:auth:browser:paste', { code }),
  cancelGrokBrowserAuth: () =>
    ipcRenderer.invoke('grok:auth:browser:cancel'),
  pickWorkspaceDirectory: (defaultPath) =>
    ipcRenderer.invoke('workspace:pick-directory', defaultPath),
  workspaceDirectoryExists: (workspaceRoot) =>
    ipcRenderer.invoke('workspace:directory-exists', workspaceRoot),
  pickLocalFiles: (defaultPath) =>
    ipcRenderer.invoke('file:pick-local-files', defaultPath),
  createConversationWorkspace: (root) =>
    ipcRenderer.invoke('conversation:create-workspace', { root }),
  alertDialog: (options) =>
    ipcRenderer.invoke('dialog:alert', options),
  chooseUnsaved: (paths) => ipcRenderer.invoke('dialog:unsaved', paths),
  confirmDialog: (options) =>
    ipcRenderer.invoke('dialog:confirm', options),
  detectLegacySessions: () =>
    ipcRenderer.invoke('kun:sessions:detect-legacy'),
  importLegacySessions: (sourceDir) =>
    ipcRenderer.invoke('kun:sessions:import-legacy', { sourceDir }),
  pickLegacySessionDir: () =>
    ipcRenderer.invoke('kun:sessions:pick-source-dir'),
  listSkills: (workspaceRoot) =>
    ipcRenderer.invoke('skill:list', { workspaceRoot }),
  listSkillRoots: (workspaceRoot) =>
    ipcRenderer.invoke('skill:list-roots', { workspaceRoot }),
  saveSkillFile: (rootPath, skillName, content, manifestContent, createOnly) =>
    ipcRenderer.invoke('skill:save-file', { rootPath, skillName, content, manifestContent, createOnly }),
  installCuratedSkill: (rootPath, skillId) =>
    ipcRenderer.invoke('skill:install-curated', { rootPath, skillId }),
  importSkillsFromGitHub: (rootPath, url) =>
    ipcRenderer.invoke('skill:import-github', { rootPath, url }),
  openSkillRoot: (rootPath) =>
    ipcRenderer.invoke('skill:open-root', rootPath),
  listUiPlugins: () =>
    ipcRenderer.invoke('ui-plugin:list'),
  installUiPlugin: () =>
    ipcRenderer.invoke('ui-plugin:install'),
  removeUiPlugin: (id) =>
    ipcRenderer.invoke('ui-plugin:remove', { id }),
  loadUiPlugin: (id) =>
    ipcRenderer.invoke('ui-plugin:load', { id }),
  activateUiPluginTheme: (id) =>
    ipcRenderer.invoke('ui-plugin:theme:activate', { id }),
  deactivateUiPluginTheme: () =>
    ipcRenderer.invoke('ui-plugin:theme:deactivate'),
  getKunConfigFile: () =>
    ipcRenderer.invoke('kun:config:read'),
  setKunConfigFile: (content: string, baseContent: string) =>
    ipcRenderer.invoke('kun:config:write', content, baseContent),
  ...createGitHubMcpAuthorizationPreloadApi(ipcRenderer),
  openKunConfigDir: () =>
    ipcRenderer.invoke('kun:config:open-dir'),
  getKunProjectConfigFile: (workspaceRoot) =>
    ipcRenderer.invoke('kun:project-config:read', { workspaceRoot }),
  setKunProjectConfigFile: (workspaceRoot, content) =>
    ipcRenderer.invoke('kun:project-config:write', { workspaceRoot, content }),
  setKunProjectConfigTrust: (workspaceRoot, trusted, expectedDigest) =>
    ipcRenderer.invoke('kun:project-config:trust', {
      workspaceRoot,
      trusted,
      ...(trusted && expectedDigest ? { expectedDigest } : {})
    }),
  openKunProjectConfigDir: (workspaceRoot) =>
    ipcRenderer.invoke('kun:project-config:open-dir', { workspaceRoot }),
  getGitBranches: (workspaceRoot) =>
    ipcRenderer.invoke('git:branches', workspaceRoot),
  getGitFileStatus: (workspaceRoot) => ipcRenderer.invoke('git:status-files', workspaceRoot),
  getWorkspaceCreationTimes,
  switchGitBranch: (workspaceRoot, branch) =>
    ipcRenderer.invoke('git:switch-branch', { workspaceRoot, branch }),
  createAndSwitchGitBranch: (workspaceRoot, branch) =>
    ipcRenderer.invoke('git:create-and-switch-branch', { workspaceRoot, branch }),
  createGitCheckpoint: (payload) =>
    ipcRenderer.invoke('git:checkpoint:create', payload),
  restoreGitCheckpoint: (payload) =>
    ipcRenderer.invoke('git:checkpoint:restore', payload),
  checkoutGitBranchWorktree: (workspaceRoot, branch) =>
    ipcRenderer.invoke('git:checkout-branch-worktree', { workspaceRoot, branch }),
  createGitBranchWorktree: (workspaceRoot, branch) =>
    ipcRenderer.invoke('git:create-branch-worktree', { workspaceRoot, branch }),
  listGitBranchWorktrees: (params) =>
    ipcRenderer.invoke('git:branch-worktrees', params),
  removeGitBranchWorktree: (params) =>
    ipcRenderer.invoke('git:remove-branch-worktree', params),
  ...worktreePreloadApi,
  ...gitTurnUndoPreloadApi,
  listEditors: () => ipcRenderer.invoke('editor:list'),
  openEditorPath: (options) =>
    ipcRenderer.invoke('editor:open-path', options),
  listWorkspaceDirectory: (options) =>
    ipcRenderer.invoke('file:list-workspace-directory', options),
  listWorkspaceFiles: (options) => ipcRenderer.invoke('file:list-workspace-files', options),
  resolveWorkspaceFile: (options) =>
    ipcRenderer.invoke('file:resolve-workspace', options),
  openWorkspaceFileInSystem: (options) =>
    ipcRenderer.invoke('file:open-workspace-system', options),
  revealWorkspaceFileInFolder: (options) =>
    ipcRenderer.invoke('file:reveal-workspace-file', options),
  readWorkspaceFile: (options) =>
    ipcRenderer.invoke('file:read-workspace', options),
  lintProjectDesignMd: (content) =>
    ipcRenderer.invoke('design:lint-project-design-md', { content }),
  readWorkspaceImage: (options) =>
    ipcRenderer.invoke('file:read-workspace-image', options),
  confirmLocalImagePreview: (options) =>
    ipcRenderer.invoke('file:confirm-local-image-preview', options),
  readWorkspacePdf: (options) =>
    ipcRenderer.invoke('file:read-workspace-pdf', options),
  openWorkspacePreviewResource: (options) =>
    ipcRenderer.invoke('file:open-workspace-preview', options),
  releaseWorkspacePreviewResource: (payload) =>
    ipcRenderer.invoke('file:release-workspace-preview', payload),
  readLocalPdfText: (options) =>
    ipcRenderer.invoke('file:read-local-pdf-text', options),
  saveWorkspaceFileAs: (payload) =>
    ipcRenderer.invoke('file:save-as', payload),
  openExtensionArtifact: (payload) =>
    ipcRenderer.invoke('extension:artifact:open', payload),
  writeWorkspaceFile: (payload) =>
    ipcRenderer.invoke('file:write-workspace', payload),
  createWorkspaceFile: (payload) =>
    ipcRenderer.invoke('file:create-workspace', payload),
  createWorkspaceDirectory: (payload) =>
    ipcRenderer.invoke('file:create-workspace-directory', payload),
  saveWorkspaceClipboardImage: (payload) =>
    ipcRenderer.invoke('file:save-workspace-clipboard-image', payload),
  pickWorkspaceImage: (payload) =>
    ipcRenderer.invoke('file:pick-workspace-image', payload),
  blenderStatus: (options = {}) => ipcRenderer.invoke('design:blender-status', options),
  previewBlender: (payload) => ipcRenderer.invoke('design:preview-blender', payload),
  exportBlender: (payload) => ipcRenderer.invoke('design:export-blender', payload),
  enableSculta: () => ipcRenderer.invoke('design:enable-sculta'),
  previewSculta: (payload) => ipcRenderer.invoke('design:preview-sculta', payload),
  exportSculta: (payload) => ipcRenderer.invoke('design:export-sculta', payload),
  handoffSculta: (payload) => ipcRenderer.invoke('design:handoff-sculta', payload),
  pickDesignModel: (payload) => ipcRenderer.invoke('file:pick-design-model', payload),
  planDesignModelEdits: (payload) => ipcRenderer.invoke('design:plan-model-edits', payload),
  exportDesignModel: (payload) => ipcRenderer.invoke('file:export-design-model', payload),
  stageDesignModelVersion: (payload) => ipcRenderer.invoke('file:stage-design-model-version', payload),
  finishDesignModelImport: (payload) => ipcRenderer.invoke('file:finish-design-model-import', payload),
  readDesignModel: (payload) => ipcRenderer.invoke('file:read-design-model', payload),
  saveWorkspaceImageBytes: (payload) =>
    ipcRenderer.invoke('file:save-workspace-image-bytes', payload),
  readClipboardImage: () =>
    ipcRenderer.invoke('clipboard:read-image'),
  writeClipboardImage: (payload) =>
    ipcRenderer.invoke('clipboard:write-image', payload),
  getPathForFile: (file) =>
    webUtils.getPathForFile(file),
  renameWorkspaceEntry: (payload) =>
    ipcRenderer.invoke('file:rename-workspace-entry', payload),
  deleteWorkspaceEntry: (payload) =>
    ipcRenderer.invoke('file:delete-workspace-entry', payload),
  watchWorkspaceFile: (payload) =>
    ipcRenderer.invoke('file:watch-workspace', payload),
  unwatchWorkspaceFile: (watchId) =>
    ipcRenderer.invoke('file:unwatch-workspace', watchId),
  onWorkspaceFileChanged: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('file:workspace-changed', wrapped)
    return () => ipcRenderer.removeListener('file:workspace-changed', wrapped)
  },
  ...writeBridge,
  ...latexApi,
  exportConversation: (payload) =>
    ipcRenderer.invoke('conversation:export', payload),
  exportConversationBatch: (payload) =>
    ipcRenderer.invoke('conversation:export-batch', payload),
  exportMemoryMarkdown: (payload) =>
    ipcRenderer.invoke('memory:export-markdown', payload),
  exportDesignPrototype: (payload) =>
    ipcRenderer.invoke('design:export-prototype', payload),
  transcribeSpeech: (payload) =>
    ipcRenderer.invoke('speech:transcribe', payload),
  getLocalWhisperModelStatus: (modelId) =>
    ipcRenderer.invoke('speech:local-whisper:status', modelId),
  downloadLocalWhisperModel: (payload) =>
    ipcRenderer.invoke('speech:local-whisper:download', payload),
  cancelLocalWhisperModel: (modelId) =>
    ipcRenderer.invoke('speech:local-whisper:cancel', modelId),
  checkLocalWhisperDownloadSources: (payload) =>
    ipcRenderer.invoke('speech:local-whisper:sources', payload),
  deleteLocalWhisperModel: (modelId) =>
    ipcRenderer.invoke('speech:local-whisper:delete', modelId),
  onLocalWhisperModelProgress: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('speech:local-whisper:progress', wrapped)
    return () => ipcRenderer.removeListener('speech:local-whisper:progress', wrapped)
  },
  ...sanottsSpeechBridge,
  startSse: (threadId, sinceSeq, streamId, options) =>
    ipcRenderer.invoke('runtime:sse:start', { threadId, sinceSeq, streamId, ...options }),
  stopSse: (streamId) => ipcRenderer.invoke('runtime:sse:stop', streamId),
  ackSse: (streamId, batchId) => ipcRenderer.invoke('runtime:sse:ack', { streamId, batchId }),
  onSseOpen: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('runtime:sse-open', wrapped)
    return () => ipcRenderer.removeListener('runtime:sse-open', wrapped)
  },
  onSseEvent: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('runtime:sse-event', wrapped)
    return () => ipcRenderer.removeListener('runtime:sse-event', wrapped)
  },
  onSseEnd: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('runtime:sse-end', wrapped)
    return () => ipcRenderer.removeListener('runtime:sse-end', wrapped)
  },
  onSseError: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('runtime:sse-error', wrapped)
    return () => ipcRenderer.removeListener('runtime:sse-error', wrapped)
  },
  onClawChannelActivity: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('claw:channel-activity', wrapped)
    return () => ipcRenderer.removeListener('claw:channel-activity', wrapped)
  },
  onTrayAction: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('tray:action', wrapped)
    return () => ipcRenderer.removeListener('tray:action', wrapped)
  },
  missionControlTogglePopout: () => ipcRenderer.invoke('mission-control:popout:toggle'),
  missionControlOpenThread: (threadId) =>
    ipcRenderer.invoke('mission-control:open-thread', { threadId }),
  onRuntimeStatus: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('runtime:status', wrapped)
    return () => ipcRenderer.removeListener('runtime:status', wrapped)
  },
  onAppQuitting: (handler) => onIpcEvent('app:quitting', handler),
  onRuntimeSettingsSyncStatus: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('runtime:settings-sync-status', wrapped)
    return () => ipcRenderer.removeListener('runtime:settings-sync-status', wrapped)
  },
  mirrorClawChannelMessage: (threadId, text, direction) =>
    ipcRenderer.invoke('claw:channel:mirror', { threadId, text, direction }),
  mirrorClawChannelMessageToFeishu: (threadId, text, direction) =>
    ipcRenderer.invoke('claw:channel:mirror-to-feishu', { threadId, text, direction }),
  createClawTaskFromText: (text, options) =>
    ipcRenderer.invoke('claw:task:create-from-text', {
      text,
      channelId: options?.channelId,
      providerId: options?.providerId,
      modelHint: options?.modelHint,
      reasoningEffort: options?.reasoningEffort,
      mode: options?.mode
    }),
  createScheduleTaskFromText: (text, options) =>
    ipcRenderer.invoke('schedule:task:create-from-text', {
      text,
      workspaceRoot: options?.workspaceRoot,
      clawChannelId: options?.clawChannelId,
      providerId: options?.providerId,
      modelHint: options?.modelHint,
      reasoningEffort: options?.reasoningEffort,
      mode: options?.mode
    }),
  runDesktopCommand: (command) =>
    ipcRenderer.invoke('desktop:command', command),
  openDailyNotes: () => ipcRenderer.invoke('daily-notes:open'),
  dailyNotes: dailyNotesWorkbenchApi,
  getWindowMiniMode: () => ipcRenderer.invoke('window:mini-mode:get'),
  onWindowMiniMode: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('window:mini-mode', wrapped)
    return () => ipcRenderer.removeListener('window:mini-mode', wrapped)
  },
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  openAgentIntegration: (input) => ipcRenderer.invoke('agent:open-integration', input),
  getComputerUsePermissions: () => ipcRenderer.invoke('computer-use:permissions'),
  requestComputerUsePermission: (kind) =>
    ipcRenderer.invoke('computer-use:request-permission', kind),
  ...browserUsePreloadApi,
  localSimulator: {
    inspect: (viewId, source) => ipcRenderer.invoke('local-simulator:inspect', { viewId, source }),
    onStep: listener => {
      const receive = (_: unknown, id: string, text: string) => listener(id, text)
      ipcRenderer.on('local-simulator:step', receive)
      return () => { ipcRenderer.removeListener('local-simulator:step', receive) }
    },
    tools: request => ipcRenderer.invoke('local-simulator:tools', request),
    list: (platform) => ipcRenderer.invoke('local-simulator:list', platform),
    start: (request) => ipcRenderer.invoke('local-simulator:start', request),
    frame: (viewId) => ipcRenderer.invoke('local-simulator:frame', viewId),
    input: (request) => ipcRenderer.invoke('local-simulator:input', request),
    stop: (viewId) => ipcRenderer.invoke('local-simulator:stop', viewId)
  },
  showTurnCompleteNotification: (payload) => ipcRenderer.invoke('notification:turn-complete', payload),
  setAppBadgeCount: (count) => ipcRenderer.invoke('app:badge-count', count),
  syncWorkboardCompletionAttention: (attention) =>
    ipcRenderer.invoke(WORKBOARD_COMPLETION_ATTENTION_CHANNEL, attention),
  requestUserAttention: (request) => ipcRenderer.invoke(USER_ATTENTION_CHANNEL, request),
  getAppVersion: () => ipcRenderer.invoke('app:version'),
  getGuiUpdateState: () => ipcRenderer.invoke('gui:update-state'),
  checkGuiUpdate: (channel) =>
    ipcRenderer.invoke('gui:update-check', channel),
  downloadGuiUpdate: (channel) =>
    ipcRenderer.invoke('gui:update-download', channel),
  installGuiUpdate: () => ipcRenderer.invoke('gui:update-install'),
  getReleaseNotice: (request) => ipcRenderer.invoke('gui:release-notice', request),
  acknowledgeReleaseNotice: (version) => ipcRenderer.invoke('gui:release-notice-ack', version),
  onGuiUpdateState: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('gui:update-state', wrapped)
    return () => ipcRenderer.removeListener('gui:update-state', wrapped)
  },
  onProviderMutationFlushRequest: (handler: ProviderMutationFlushRequestHandler) => {
    const wrapped = (_event: Electron.IpcRendererEvent, request: Parameters<ProviderMutationFlushRequestHandler>[0]) => {
      void handler(request).then((result) => ipcRenderer.invoke('provider-mutation:flush-ack', result))
    }
    ipcRenderer.on('provider-mutation:flush-request', wrapped)
    return () => ipcRenderer.removeListener('provider-mutation:flush-request', wrapped)
  },
  logError: (category, message, detail) =>
    ipcRenderer.invoke('log:error', { category, message, detail }),
  getLogPath: () => ipcRenderer.invoke('log:get-path'),
  openLogDir: () => ipcRenderer.invoke('log:open-dir'),
  dshMarket: (request) => ipcRenderer.invoke('extension:dsh-market', request),
  orcaPlugins: (request) => ipcRenderer.invoke('extension:orca', request),
  onOrcaUpdate: (handler) => {
    const wrapped = (_event: Electron.IpcRendererEvent, value: import('../shared/orca').OrcaUpdate) => handler(value)
    ipcRenderer.on('extension:orca-update', wrapped)
    return () => ipcRenderer.removeListener('extension:orca-update', wrapped)
  },
  extensionPickPackage: () => ipcRenderer.invoke('extension:pick-package'),
  extensionPickDevelopmentDirectory: () =>
    ipcRenderer.invoke('extension:pick-development-directory'),
  extensionListLocalProviderCandidates: () =>
    ipcRenderer.invoke('extension:list-local-provider-candidates'),
  extensionOpenLocalProviderDirectory: (path) =>
    ipcRenderer.invoke('extension:open-local-provider-directory', path),
  extensionGetWorkbench: (request) =>
    ipcRenderer.invoke('extension:workbench:get', request),
  extensionList: (request) => ipcRenderer.invoke('extension:list', request),
  extensionGet: (extensionId) => ipcRenderer.invoke('extension:get', extensionId),
  extensionDiagnostics: (extensionId) =>
    ipcRenderer.invoke('extension:diagnostics', extensionId),
  extensionInstall: (request) => ipcRenderer.invoke('extension:install', request),
  extensionEnable: (request) => ipcRenderer.invoke('extension:enable', request),
  extensionDisable: (request) => ipcRenderer.invoke('extension:disable', request),
  extensionSetPermissions: (request) =>
    ipcRenderer.invoke('extension:set-permissions', request),
  extensionReviewPermissions: (request) =>
    ipcRenderer.invoke('extension:review-permissions', request),
  extensionRollback: (request) => ipcRenderer.invoke('extension:rollback', request),
  extensionUninstall: (request) => ipcRenderer.invoke('extension:uninstall', request),
  extensionReload: (request) => ipcRenderer.invoke('extension:reload', request),
  extensionInvokeCommand: (request) =>
    ipcRenderer.invoke('extension:invoke-command', request),
  extensionCreateViewSession: (request) =>
    ipcRenderer.invoke('extension:view-session:create', request),
  extensionDisposeViewSession: (request) =>
    ipcRenderer.invoke('extension:view-session:dispose', request),
  onExtensionViewSessionInvalidated: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('extension:view-session:invalidated', wrapped)
    return () => ipcRenderer.removeListener('extension:view-session:invalidated', wrapped)
  },
  extensionExternalBrowserControl: (request) =>
    ipcRenderer.invoke('extension:external-browser:control', request),
  onExtensionExternalBrowserState: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('extension:external-browser-state', wrapped)
    return () => ipcRenderer.removeListener('extension:external-browser-state', wrapped)
  },
  extensionPostViewMessage: (request) =>
    ipcRenderer.invoke('extension:view-session:message', request),
  extensionReadViewEvents: (request) =>
    ipcRenderer.invoke('extension:view-session:events', request),
  onExtensionViewEvent: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('extension:view-event', wrapped)
    return () => ipcRenderer.removeListener('extension:view-event', wrapped)
  },
  onExtensionComposerContext: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('extension:composer-context-attached', wrapped)
    return () => ipcRenderer.removeListener('extension:composer-context-attached', wrapped)
  },
  onExtensionNotifications: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('extension:notifications', wrapped)
    return () => ipcRenderer.removeListener('extension:notifications', wrapped)
  },
  extensionRespondNotification: (request) =>
    ipcRenderer.invoke('extension:notification:respond', request),
  extensionListAccounts: (request) =>
    ipcRenderer.invoke('extension:accounts:list', request),
  extensionListModelProviders: (request) =>
    ipcRenderer.invoke('extension:model-providers:list', request),
  extensionListProviderModels: (request) =>
    ipcRenderer.invoke('extension:model-providers:list-models', request),
  extensionLoadConfiguration: (request) =>
    ipcRenderer.invoke('extension:configuration:load', request),
  extensionUpdateConfiguration: (request) =>
    ipcRenderer.invoke('extension:configuration:update', request),
  extensionCreateAccountSession: (request) =>
    ipcRenderer.invoke('extension:accounts:create-session', request),
  extensionGetAccountSession: (request) =>
    ipcRenderer.invoke('extension:accounts:get-session', request),
  extensionCompleteAccountSession: (request) =>
    ipcRenderer.invoke('extension:accounts:complete-session', request),
  extensionCancelAccountSession: (request) =>
    ipcRenderer.invoke('extension:accounts:cancel-session', request),
  extensionDeleteAccount: (request) =>
    ipcRenderer.invoke('extension:accounts:delete', request),
  extensionRenameAccount: (request) =>
    ipcRenderer.invoke('extension:accounts:rename', request),
  extensionReplaceApiKeyAccount: (request) =>
    ipcRenderer.invoke('extension:accounts:replace-api-key', request),
  extensionCreateApiKeyAccount: (request) =>
    ipcRenderer.invoke('extension:accounts:create-api-key', request),
  extensionSetProviderBinding: (request) =>
    ipcRenderer.invoke('extension:providers:set-binding', request),
  extensionRequestConsent: (request) =>
    ipcRenderer.invoke('extension:consent:request', request),
  extensionSyncHostContentScripts: (request) =>
    ipcRenderer.invoke('extension:sync-host-content-scripts', request),
  resetRemoteSshHostKey: (hostId) => ipcRenderer.invoke('remote-ssh:host-key:reset', hostId),
  disconnectRemoteSshHost: (hostId) => ipcRenderer.invoke('remote-ssh:disconnect', hostId),
  pickRemoteSshIdentityFile: () => ipcRenderer.invoke('remote-ssh:pick-identity-file'),
  connectRemoteSshHost: (hostId) => ipcRenderer.invoke('remote-ssh:connect', hostId),
  listRemoteSshHosts: () => ipcRenderer.invoke('remote-ssh:hosts:list'),
  createRemoteSshHost: (host) => ipcRenderer.invoke('remote-ssh:hosts:create', host),
  updateRemoteSshHost: (id, host) => ipcRenderer.invoke('remote-ssh:hosts:update', { id, host }),
  removeRemoteSshHost: (hostId) => ipcRenderer.invoke('remote-ssh:hosts:remove', hostId),
  confirmRemoteSshHostKey: (confirmation) => ipcRenderer.invoke('remote-ssh:host-key:confirm', confirmation),
  createRemoteSshTerminal: (payload) => ipcRenderer.invoke('remote-ssh:terminal:create', payload),
  writeToRemoteSshTerminal: (payload) => ipcRenderer.invoke('remote-ssh:terminal:write', payload),
  resizeRemoteSshTerminal: (payload) => ipcRenderer.invoke('remote-ssh:terminal:resize', payload),
  disposeRemoteSshTerminal: (sessionId) => ipcRenderer.invoke('remote-ssh:terminal:dispose', sessionId),
  onRemoteSshTerminalData: (handler) => {
    const wrapped = (_: Electron.IpcRendererEvent, payload: Parameters<typeof handler>[0]) => handler(payload)
    ipcRenderer.on('remote-ssh:terminal:data', wrapped)
    return () => ipcRenderer.removeListener('remote-ssh:terminal:data', wrapped)
  },
  onRemoteSshTerminalExit: (handler) => {
    const wrapped = (_: Electron.IpcRendererEvent, payload: Parameters<typeof handler>[0]) => handler(payload)
    ipcRenderer.on('remote-ssh:terminal:exit', wrapped)
    return () => ipcRenderer.removeListener('remote-ssh:terminal:exit', wrapped)
  },
  createTerminal: (payload) => ipcRenderer.invoke('terminal:create', payload),
  writeToTerminal: (payload) => ipcRenderer.invoke('terminal:write', payload),
  resizeTerminal: (payload) => ipcRenderer.invoke('terminal:resize', payload),
  disposeTerminal: (sessionId) => ipcRenderer.invoke('terminal:dispose', sessionId),
  onTerminalData: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('terminal:data', wrapped)
    return () => ipcRenderer.removeListener('terminal:data', wrapped)
  },
  onTerminalExit: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('terminal:exit', wrapped)
    return () => ipcRenderer.removeListener('terminal:exit', wrapped)
  },
  remoteAccessGetStatus: () => ipcRenderer.invoke('remote:status:get'),
  remoteAccessSetConfig: (patch) => ipcRenderer.invoke('remote:config:set', patch),
  remoteAccessSetPassword: (password) => ipcRenderer.invoke('remote:password:set', password),
  remoteAccessRevokeSessions: () => ipcRenderer.invoke('remote:sessions:revoke'),
  remoteAccessDetectTailscale: () => ipcRenderer.invoke('remote:tailscale:detect'),
  onRemoteAccessStatusChanged: (handler) => {
    const wrapped = (
      _: Electron.IpcRendererEvent,
      payload: Parameters<typeof handler>[0]
    ) => handler(payload)
    ipcRenderer.on('remote:status-changed', wrapped)
    return () => ipcRenderer.removeListener('remote:status-changed', wrapped)
  },
  ...paperApi,
  ...marketApi,
  ...colabApi,
  ...gitCommitApi,
  ...terminalDockApi,
  ...appSandboxPreloadApi,
  pets: petsPreloadApi
} satisfies KunGuiApi
contextBridge.exposeInMainWorld('kunGui', api)
exposeKundiveLauncher()
