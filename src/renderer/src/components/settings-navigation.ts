import type { KubaiIconComponent } from 'kubai-icons-react'
import Archive from 'kubai-icons-react/icons/archive'
import AudioLines from 'kubai-icons-react/icons/audio-lines'
import Bell from 'kubai-icons-react/icons/bell'
import Bot from 'kubai-icons-react/icons/bot'
import Brain from 'kubai-icons-react/icons/brain'
import Broom from 'kubai-icons-react/icons/broom'
import Cable from 'kubai-icons-react/icons/cable'
import Cloud from 'kubai-icons-react/icons/cloud'
import Code from 'kubai-icons-react/icons/code'
import Flask from 'kubai-icons-react/icons/flask'
import Folder from 'kubai-icons-react/icons/folder'
import FolderSync from 'kubai-icons-react/icons/folder-sync'
import GraduationCap from 'kubai-icons-react/icons/graduation-cap'
import HardDrive from 'kubai-icons-react/icons/hard-drive'
import Keyboard from 'kubai-icons-react/icons/keyboard'
import Mic from 'kubai-icons-react/icons/mic'
import MoonStar from 'kubai-icons-react/icons/moon-star'
import PackageUp from 'kubai-icons-react/icons/package-up'
import Palette from 'kubai-icons-react/icons/palette'
import Paw from 'kubai-icons-react/icons/paw'
import Pen from 'kubai-icons-react/icons/pen'
import Plug from 'kubai-icons-react/icons/plug'
import Puzzle from 'kubai-icons-react/icons/puzzle'
import Route from 'kubai-icons-react/icons/route'
import Server from 'kubai-icons-react/icons/server'
import Settings from 'kubai-icons-react/icons/settings'
import ShieldCheck from 'kubai-icons-react/icons/shield-check'
import Sliders from 'kubai-icons-react/icons/sliders'
import Smartphone from 'kubai-icons-react/icons/smartphone'
import Sparkles from 'kubai-icons-react/icons/sparkles'
import Stethoscope from 'kubai-icons-react/icons/stethoscope'
import Terminal from 'kubai-icons-react/icons/terminal'
import Trash from 'kubai-icons-react/icons/trash'
import { SubagentIcon } from './subagents/SubagentIcon'
import Wand from 'kubai-icons-react/icons/wand'
import Workflow from 'kubai-icons-react/icons/workflow'
import Wrench from 'kubai-icons-react/icons/wrench'
import type { SettingsRouteSection } from '../store/settings-route-sections'
import { supportsKundive } from '../kundive/platform'

export type SettingsCategory =
  | 'general'
  | 'appearance'
  | 'notifications'
  | 'shortcuts'
  | 'easterEgg'
  | 'providers'
  | 'gateway'
  | 'speechToText'
  | 'mediaGeneration'
  | 'agents'
  | 'permissions'
  | 'skills'
  | 'mcp'
  | 'connections'
  | 'memory'
  | 'subagents'
  | 'projects'
  | 'harnesses'
  | 'collaboration'
  | 'claw'
  | 'extensions'
  | 'code'
  | 'terminal'
  | 'write'
  | 'paper'
  | 'design'
  | 'archives'
  | 'dataMigration'
  | 'storage'
  | 'storageCleanup'
  | 'laboratory'
  | 'agentRuntime'
  | 'debug'
  | 'updates'
  | 'uninstall'
  | 'pets'
  | 'cloudCompute'

export type SettingsNavigationItem = {
  category: SettingsCategory
  labelKey: string
  navigationLabelKey?: string
  /** Translation keys of the settings a page holds, so search finds "port" → Advanced runtime. */
  searchKeys?: readonly string[]
  icon: KubaiIconComponent
  extensionOnly?: boolean
  windowsOnly?: boolean
  desktopOnly?: boolean
}

export type SettingsNavigationGroup = {
  id: string
  labelKey: string
  items: SettingsNavigationItem[]
}

/**
 * One destination per topic. Pages keep at most four tabs and never nest tab
 * rows; settings that are only a switch or two live in cards, not tabs.
 */
export const SETTINGS_NAVIGATION_GROUPS: SettingsNavigationGroup[] = [
  {
    id: 'general',
    labelKey: 'settingsIaGroupGeneral',
    items: [
      {
        category: 'general', labelKey: 'general', icon: Settings,
        searchKeys: ['language', 'composerSendKey', 'chatWelcomeMessage', 'desktopBehavior', 'desktopOpenAtLogin', 'desktopKeepAwake', 'onboardingPreview']
      },
      {
        category: 'appearance', labelKey: 'settingsIaAppearance', icon: MoonStar,
        searchKeys: ['theme', 'fontScale', 'chatContentMaxWidth', 'streamingTextEffect', 'cursorSpotlight', 'colorPaletteTitle', 'darkUiColorsTitle']
      },
      {
        category: 'notifications', labelKey: 'settingsIaNotifications', icon: Bell,
        searchKeys: ['turnCompleteNotification', 'subagentTurnCompleteNotification', 'quotaReminderNotification']
      },
      { category: 'shortcuts', labelKey: 'keyboardShortcuts', navigationLabelKey: 'settingsNavShortcuts', icon: Keyboard },
      { category: 'pets', labelKey: 'petsTitle', navigationLabelKey: 'settingsNavPets', icon: Paw, desktopOnly: true },
      { category: 'easterEgg', labelKey: 'easterEgg', navigationLabelKey: 'settingsIaAvatar', icon: Sparkles }
    ]
  },
  {
    id: 'models',
    labelKey: 'settingsIaGroupModels',
    items: [
      {
        category: 'providers', labelKey: 'settingsIaProviders', icon: Server,
        searchKeys: ['modelProviderGlobalNetwork']
      },
      {
        category: 'gateway', labelKey: 'settingsIaGateway', icon: Route,
        searchKeys: ['modelProviderModeRoutes']
      },
      { category: 'speechToText', labelKey: 'speechToText', navigationLabelKey: 'settingsIaSpeechInput', icon: Mic },
      {
        category: 'mediaGeneration', labelKey: 'mediaGeneration', icon: AudioLines,
        searchKeys: ['imageGen', 'textToSpeech', 'musicGeneration', 'videoGeneration']
      }
    ]
  },
  {
    id: 'assistant',
    labelKey: 'settingsIaGroupAssistant',
    items: [
      {
        category: 'agents', labelKey: 'settingsIaAssistant', icon: Bot,
        searchKeys: ['kunProvider', 'kunModel', 'codePromptPrefix', 'kunPromptOptimization', 'kunComposerPrediction', 'kunTermLearning', 'kunTermLearningDesc', 'browserUseSettingsTitle', 'autoStart']
      },
      {
        category: 'permissions', labelKey: 'settingsIaPermissions', icon: ShieldCheck,
        searchKeys: ['toolPermissionMode', 'approvalReviewModelTitle', 'designQualityTitle']
      },
      { category: 'skills', labelKey: 'settingsIaSkills', icon: Wand, searchKeys: ['skillsDetectedDirs', 'skillsScanDirs', 'labPptTitle', 'labPptImageAssets'] },
      { category: 'mcp', labelKey: 'settingsIaMcp', icon: Wrench, searchKeys: ['mcpSearchEnabled', 'mcpEditor'] },
      { category: 'memory', labelKey: 'memory', icon: Brain },
      { category: 'subagents', labelKey: 'subagents', icon: SubagentIcon },
      { category: 'projects', labelKey: 'settingsIaProjects', icon: Folder, searchKeys: ['projectConfigTitle'] }
    ]
  },
  {
    id: 'connect',
    labelKey: 'settingsIaGroupConnect',
    items: [
      {
        category: 'connections', labelKey: 'settingsIaConnections', icon: Plug,
        searchKeys: ['notion', 'figma', 'github', 'gmail', 'personalAccessToken']
      },
      {
        category: 'cloudCompute', labelKey: 'settingsIaCloudCompute', icon: Cloud, desktopOnly: true,
        searchKeys: ['colabCliTitle', 'colabConnectionsCardTitle', 'colabSafetyCardTitle']
      },
      { category: 'harnesses', labelKey: 'settingsIaHarnesses', icon: Cable },
      { category: 'collaboration', labelKey: 'settingsIaCollaboration', icon: Workflow },
      { category: 'claw', labelKey: 'claw', navigationLabelKey: 'settingsNavPhone', icon: Smartphone },
      { category: 'extensions', labelKey: 'extensions', icon: Puzzle, extensionOnly: true }
    ]
  },
  {
    id: 'workspaces',
    labelKey: 'settingsIaGroupWorkspaces',
    items: [
      {
        category: 'code', labelKey: 'settingsIaCode', icon: Code,
        searchKeys: ['workspaceRoot', 'conversationWorkspaceRoot', 'worktree', 'gitCheckpointTitle']
      },
      { category: 'terminal', labelKey: 'terminal', icon: Terminal, searchKeys: ['terminalColorMode'] },
      {
        category: 'write', labelKey: 'write', icon: Pen,
        searchKeys: ['writeTypography', 'writeInlineCompletion', 'writeSelectionAssistTitle', 'writeAgentPresets']
      },
      { category: 'paper', labelKey: 'settingsIaPaper', icon: GraduationCap },
      { category: 'design', labelKey: 'design', icon: Palette }
    ]
  },
  {
    id: 'data',
    labelKey: 'settingsGroupData',
    items: [
      { category: 'archives', labelKey: 'archives', navigationLabelKey: 'settingsNavArchives', icon: Archive },
      {
        category: 'dataMigration', labelKey: 'dataMigration', navigationLabelKey: 'settingsNavMigration',
        icon: FolderSync, searchKeys: ['legacyImportTitle']
      },
      {
        category: 'storageCleanup', labelKey: 'storageCleanup', icon: Broom,
        searchKeys: ['storageCleanupAutoTitle', 'storageCleanupTrashTitle']
      },
      { category: 'storage', labelKey: 'storageRelocation', icon: HardDrive, windowsOnly: true }
    ]
  },
  {
    id: 'system',
    labelKey: 'settingsGroupSystem',
    items: [
      {
        category: 'laboratory', labelKey: 'settingsIaLabs', icon: Flask,
        searchKeys: ['computerUseTitle', 'graphSettingsTitle', 'labProjectBoardTitle', 'labContextCompressionTitle', 'labAutoPlanBuildTitle']
      },
      {
        category: 'agentRuntime', labelKey: 'settingsIaRuntime', icon: Sliders,
        searchKeys: ['port', 'kunBinary', 'kunDataDir', 'runtimeToken', 'kunTokenEconomy', 'kunInstructions', 'kunStorageBackend', 'kunMaxConcurrentTurns', 'kunToolOutputLimits', 'kunDiagnostics']
      },
      {
        category: 'debug', labelKey: 'settingsIaDiagnostics', icon: Stethoscope,
        searchKeys: ['logTitle', 'logDir', 'llmDebugRecords']
      },
      { category: 'updates', labelKey: 'updates', navigationLabelKey: 'settingsNavUpdates', icon: PackageUp },
      { category: 'uninstall', labelKey: 'uninstall', icon: Trash }
    ]
  }
]

const SETTINGS_CATEGORY_DESCRIPTION_KEYS: Record<SettingsCategory, string> = {
  general: 'settingsIaGeneralDesc',
  pets: 'petsDesc',
  appearance: 'settingsIaAppearanceDesc',
  notifications: 'settingsIaNotificationsDesc',
  shortcuts: 'shortcutsDesc',
  easterEgg: 'uiModeWorkshopDesc',
  providers: 'providersDesc',
  gateway: 'settingsIaGatewayDesc',
  speechToText: 'speechToTextEnabledDesc',
  mediaGeneration: 'mediaGenerationDesc',
  agents: 'settingsIaAssistantDesc',
  permissions: 'settingsIaPermissionsDesc',
  skills: 'settingsIaSkillsDesc',
  mcp: 'settingsIaMcpDesc',
  connections: 'settingsIaConnectionsDesc',
  cloudCompute: 'settingsIaCloudComputeDesc',
  memory: 'memoryOverviewDesc',
  subagents: 'subagentsSettingsIntro',
  projects: 'settingsIaProjectsDesc',
  harnesses: 'settingsIaHarnessesDesc',
  collaboration: 'settingsIaCollaborationDesc',
  claw: 'clawEnabledDesc',
  extensions: 'extensionsDesc',
  code: 'settingsIaCodeDesc',
  terminal: 'settingsIaTerminalDesc',
  write: 'writeDesc',
  paper: 'settingsIaPaperDesc',
  design: 'designDesc',
  archives: 'archivesOverviewDesc',
  dataMigration: 'dataMigrationSubtitle',
  storage: 'storageRelocationSubtitle',
  storageCleanup: 'storageCleanupDesc',
  laboratory: 'settingsIaLabsDesc',
  agentRuntime: 'settingsIaRuntimeDesc',
  debug: 'settingsIaDiagnosticsDesc',
  updates: 'guiUpdateDesc',
  uninstall: 'uninstallSubtitle'
}

/** Settings pages the Kun Agents section renders, one panel each. */
export const AGENT_SETTINGS_PANELS = {
  agents: 'assistant',
  permissions: 'permissions',
  skills: 'skills',
  mcp: 'tools',
  projects: 'project',
  agentRuntime: 'runtime',
  harnesses: 'harnesses',
  collaboration: 'collaboration'
} as const satisfies Partial<Record<SettingsCategory, string>>

export type AgentSettingsCategory = keyof typeof AGENT_SETTINGS_PANELS
export type AgentSettingsPanel = (typeof AGENT_SETTINGS_PANELS)[AgentSettingsCategory]

export function isAgentSettingsCategory(category: SettingsCategory): category is AgentSettingsCategory {
  return Object.prototype.hasOwnProperty.call(AGENT_SETTINGS_PANELS, category)
}

/**
 * Deep links predate this layout: several used to name a tab inside another
 * page. Each still resolves to the page that now owns that content.
 */
const ROUTE_SECTION_CATEGORIES: Record<SettingsRouteSection, SettingsCategory> = {
  general: 'general',
  appearance: 'appearance',
  notifications: 'notifications',
  providers: 'providers',
  gateway: 'gateway',
  extensions: 'extensions',
  write: 'write',
  paper: 'paper',
  design: 'design',
  imageGeneration: 'mediaGeneration',
  mediaGeneration: 'mediaGeneration',
  speak: 'mediaGeneration',
  speechToText: 'speechToText',
  agents: 'agents',
  termLearning: 'agents',
  agentsHarnesses: 'harnesses',
  agentsCollaboration: 'collaboration',
  projects: 'projects',
  agentRuntime: 'agentRuntime',
  laboratory: 'laboratory',
  subagents: 'subagents',
  archives: 'archives',
  code: 'code',
  worktree: 'code',
  memory: 'memory',
  permissions: 'permissions',
  skill: 'skills',
  mcp: 'mcp',
  shortcuts: 'shortcuts',
  easterEgg: 'easterEgg',
  pets: 'pets',
  claw: 'claw',
  updates: 'updates',
  terminal: 'terminal',
  debug: 'debug',
  storage: 'storage',
  storageCleanup: 'storageCleanup',
  dataMigration: 'dataMigration',
  cloudCompute: 'cloudCompute'
}

export function settingsCategoryForRouteSection(section: SettingsRouteSection | null | undefined): SettingsCategory {
  return (section && ROUTE_SECTION_CATEGORIES[section]) || 'agents'
}

export function settingsNavigationItem(category: SettingsCategory): SettingsNavigationItem | null {
  for (const group of SETTINGS_NAVIGATION_GROUPS) {
    const item = group.items.find((candidate) => candidate.category === category)
    if (item) return item
  }
  return null
}

export function settingsCategoryLabelKey(category: SettingsCategory): string {
  return settingsNavigationItem(category)?.labelKey ?? 'title'
}

export function settingsCategoryDescriptionKey(category: SettingsCategory): string {
  return SETTINGS_CATEGORY_DESCRIPTION_KEYS[category]
}

/** Platform and extension guards shared by the full sidebar and the compact picker. */
export function visibleSettingsNavigationGroups({
  extensionSettingsAvailable,
  platform,
  desktopShell = false
}: {
  extensionSettingsAvailable: boolean
  platform: string
  desktopShell?: boolean
}): SettingsNavigationGroup[] {
  return SETTINGS_NAVIGATION_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) =>
      (!item.extensionOnly || extensionSettingsAvailable) &&
      (!item.windowsOnly || platform === 'win32') &&
      (!item.desktopOnly || desktopShell)
    ).map((item) => item.category === 'laboratory' && supportsKundive(platform) && desktopShell
      ? { ...item, searchKeys: [...(item.searchKeys ?? []), 'labKundiveTitle'] }
      : item)
  })).filter((group) => group.items.length > 0)
}

/** Short sidebar label; falls back to the full title when no short label is translated. */
export function settingsNavigationLabel(item: SettingsNavigationItem, t: (key: string) => string): string {
  const fullLabel = t(item.labelKey)
  const navigationLabelKey = item.navigationLabelKey ?? item.labelKey
  const translated = t(navigationLabelKey)
  return translated === navigationLabelKey ? fullLabel : translated
}

function normalizeSearchText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** Untranslated keys fall back to themselves; never let a raw key become searchable text. */
function translatedOrEmpty(key: string, t: (key: string) => string): string {
  const value = t(key)
  return value === key ? '' : value
}

/**
 * Case- and width-insensitive match against everything a person may remember
 * about a page: its short and full names, its group, its description and the
 * names of the settings it holds.
 */
export function filterSettingsNavigationGroups(
  groups: SettingsNavigationGroup[],
  query: string,
  t: (key: string) => string
): SettingsNavigationGroup[] {
  const needle = normalizeSearchText(query)
  if (!needle) return groups
  const terms = needle.split(' ')
  return groups.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      const haystack = normalizeSearchText([
        item.category,
        t(item.labelKey),
        settingsNavigationLabel(item, t),
        t(group.labelKey),
        t(settingsCategoryDescriptionKey(item.category)),
        ...(item.searchKeys ?? []).map((key) => translatedOrEmpty(key, t))
      ].join(' '))
      return terms.every((term) => haystack.includes(term))
    })
  })).filter((group) => group.items.length > 0)
}
