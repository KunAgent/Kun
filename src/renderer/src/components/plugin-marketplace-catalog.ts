import type { SkillListItem, SkillRootListItem } from '@shared/kun-gui-api'
import { DEFAULT_SKILL_INSTALL_ROOT_ID } from '@shared/skill-dirs'
import type { SkillRootId } from '../lib/skill-root-preference'
import {
  BUILTIN_GITHUB_MCP_MANAGED_BY,
  BUILTIN_GITHUB_MCP_SERVER_ID
} from '@shared/github-mcp'
import type { CoreRuntimeToolDiagnosticsJson } from '../agent/kun-contract'
import {
  GUI_SCHEDULE_MCP_SERVER_ID,
  buildMcpConfig,
  buildRemoteOAuthMcpConfig,
  buildRemoteMcpServer,
  isJsonRecord,
  mcpConfigHasServer,
  mcpServerDescription,
  mcpServerStatus,
  mcpServersFromConfig,
  mcpStatusTone,
  parseMcpJsonConfig,
  type JsonRecord,
  type MarketplaceItem,
  type SkillRootOption
} from './plugin-marketplace-config'

export function itemTitle(item: MarketplaceItem, t: (key: string) => string): string {
  return item.title ?? (item.titleKey ? t(item.titleKey) : item.id)
}

export function itemDescription(item: MarketplaceItem, t: (key: string) => string): string {
  return item.description ?? (item.descriptionKey ? t(item.descriptionKey) : '')
}

export function skillMarketplaceItemsFromDiscoveredSkills(
  skills: SkillListItem[],
  labels: { project: string; global: string }
): MarketplaceItem[] {
  return skills.map((skill) => ({
    id: skill.id,
    kind: 'skill' as const,
    title: skill.name,
    description: skill.description ?? skill.root,
    group: 'personal' as const,
    sourceLabel: skill.scope === 'project' ? labels.project : labels.global
  }))
}

/** Last two path segments, e.g. `/Users/me/.claude/skills` → `.claude/skills`. */
export function skillRootShortLabel(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts.slice(-2).join('/') || path
}

/**
 * Builds the skill-root picker options from the backend's detected roots
 * (`skill:list-roots`) — the same source the settings page renders — so the
 * marketplace stays in sync instead of hardcoding a fixed subset of dirs.
 * Common dirs use their i18n label; user-added extra dirs fall back to a short
 * path label. (#321)
 */
export function skillRootOptionsFromRoots(
  roots: SkillRootListItem[],
  t: (key: string) => string
): SkillRootOption[] {
  return roots.map((root) => ({
    id: root.id,
    label: root.labelKey ? t(root.labelKey) : skillRootShortLabel(root.path),
    path: root.path,
    scope: root.scope,
    enabled: root.enabled,
    exists: root.exists,
    writable: root.writable !== false,
    skillCount: root.skillCount
  }))
}

/**
 * Picks the active install target for skills.
 * - Honors a saved preference only when it is still writable (or explicitly
 *   chosen in the current session, e.g. to open a read-only folder).
 * - Otherwise defaults to Kun's own `~/.kun/skills` (`global-deepseek`) when
 *   enabled and writable, falling back to other enabled writable roots before
 *   ever landing on a read-only directory.
 */
export function selectSkillRootOption(
  options: readonly SkillRootOption[],
  preferredId: SkillRootId,
  config?: { allowReadOnlyPreferred?: boolean }
): SkillRootOption | undefined {
  if (options.length === 0) return undefined
  const isWritable = (option: SkillRootOption): boolean => option.writable !== false
  const preferred = preferredId
    ? options.find((option) => option.id === preferredId)
    : undefined
  if (preferred && (isWritable(preferred) || config?.allowReadOnlyPreferred)) {
    return preferred
  }
  return (
    options.find((option) => option.id === DEFAULT_SKILL_INSTALL_ROOT_ID && option.enabled && isWritable(option)) ??
    options.find((option) => option.scope === 'global' && option.enabled && isWritable(option)) ??
    options.find((option) => option.enabled && isWritable(option)) ??
    options.find((option) => option.id === DEFAULT_SKILL_INSTALL_ROOT_ID && isWritable(option)) ??
    options.find((option) => isWritable(option)) ??
    options.find((option) => option.id === DEFAULT_SKILL_INSTALL_ROOT_ID && option.enabled) ??
    options.find((option) => option.enabled) ??
    options[0]
  )
}

export function mcpMarketplaceItemsFromConfigAndDiagnostics(
  configText: string,
  diagnostics: CoreRuntimeToolDiagnosticsJson | null,
  labels: {
    configured: string
    connected: string
    error: string
    disabled: string
  }
): MarketplaceItem[] {
  const servers = new Map<string, {
    id: string
    config?: JsonRecord
    diagnostic?: JsonRecord
  }>()
  try {
    const configServers = mcpServersFromConfig(parseMcpJsonConfig(configText))
    for (const [id, value] of Object.entries(configServers)) {
      if (!id.trim()) continue
      servers.set(id, {
        id,
        config: isJsonRecord(value) ? value : {}
      })
    }
  } catch {
    /* Invalid config is surfaced elsewhere; keep the marketplace render resilient. */
  }
  for (const diagnostic of diagnostics?.mcpServers ?? []) {
    const id = typeof diagnostic.id === 'string' ? diagnostic.id.trim() : ''
    if (!id) continue
    const existing = servers.get(id)
    servers.set(id, {
      id,
      config: existing?.config,
      diagnostic
    })
  }
  return [...servers.values()].map(({ id, config, diagnostic }) => {
    const status = mcpServerStatus(diagnostic, config)
    const details = { ...(config ?? {}), ...(diagnostic ?? {}) }
    const sourceLabel =
      status === 'connected' || status === 'available' ? labels.connected :
      status === 'error' || status === 'unavailable' || status === 'authorization_required' ? labels.error :
      status === 'disabled' ? labels.disabled :
      labels.configured
    const detail = mcpServerDescription(details, labels.configured)
    const catalogItem = RECOMMENDED_ITEMS.find((entry) => entry.kind === 'mcp' && entry.id === id)
    return {
      id,
      kind: 'mcp' as const,
      title: id,
      // Keep the catalog description for known servers so installing an item
      // does not replace its human-readable intro with the raw status string (#211).
      ...(catalogItem?.descriptionKey
        ? { descriptionKey: catalogItem.descriptionKey }
        : catalogItem?.description
          ? { description: catalogItem.description }
          : { description: detail }),
      detail,
      group: 'personal' as const,
      sourceLabel,
      statusTone: mcpStatusTone(status)
    }
  }).sort((left, right) => left.title.localeCompare(right.title))
}

export function hasUserConfiguredGitHubMcp(configText: string): boolean {
  return mcpConfigHasServer(configText, BUILTIN_GITHUB_MCP_SERVER_ID)
}

export function isSystemManagedMcpServerId(
  id: string,
  configText: string,
  diagnostics?: CoreRuntimeToolDiagnosticsJson | null
): boolean {
  if (id === GUI_SCHEDULE_MCP_SERVER_ID) return true
  if (id !== BUILTIN_GITHUB_MCP_SERVER_ID || hasUserConfiguredGitHubMcp(configText)) return false
  const runtimeGitHub = diagnostics?.mcpServers?.find((server) => server.id === id)
  return runtimeGitHub
    ? runtimeGitHub.managedBy === BUILTIN_GITHUB_MCP_MANAGED_BY
    : true
}

/** Hide the built-in card when the user deliberately supplies `github`. */
export function recommendedMarketplaceItemsForMcpConfig(
  configText: string,
  diagnostics?: CoreRuntimeToolDiagnosticsJson | null
): MarketplaceItem[] {
  if (isSystemManagedMcpServerId(BUILTIN_GITHUB_MCP_SERVER_ID, configText, diagnostics)) {
    return RECOMMENDED_ITEMS
  }
  return RECOMMENDED_ITEMS.filter((item) =>
    item.kind !== 'mcp' || item.id !== BUILTIN_GITHUB_MCP_SERVER_ID
  )
}

/** Put managed-server connection and credential errors on their built-in cards. */
export function overlaySystemManagedMcpDiagnostics(
  items: readonly MarketplaceItem[],
  diagnostics: CoreRuntimeToolDiagnosticsJson | null,
  labels: Parameters<typeof mcpMarketplaceItemsFromConfigAndDiagnostics>[2]
): MarketplaceItem[] {
  const runtimeItems = mcpMarketplaceItemsFromConfigAndDiagnostics('', diagnostics, labels)
  const runtimeById = new Map(runtimeItems.map((item) => [item.id, item]))
  return items.map((item) => {
    if (item.kind !== 'mcp' || !item.systemManaged) return item
    const runtime = runtimeById.get(item.id)
    if (!runtime) return item
    return {
      ...item,
      sourceLabel: runtime.sourceLabel,
      detail: runtime.detail,
      statusTone: runtime.statusTone
    }
  })
}

export const RECOMMENDED_ITEMS: MarketplaceItem[] = [
  {
    id: GUI_SCHEDULE_MCP_SERVER_ID,
    kind: 'mcp',
    titleKey: 'pluginMcpGuiScheduleTitle',
    descriptionKey: 'pluginMcpGuiScheduleDesc',
    group: 'recommended',
    systemManaged: true
  },
  {
    id: 'playwright',
    kind: 'mcp',
    categories: ['browser'],
    titleKey: 'pluginMcpPlaywrightTitle',
    descriptionKey: 'pluginMcpPlaywrightDesc',
    group: 'recommended',
    mcpConfig: () =>
      buildMcpConfig(
        'playwright',
        'npx',
        ['-y', '@playwright/mcp@0.0.77', '--headless']
      ),
    supplyChain: { source: 'mcp', packageName: '@playwright/mcp', version: '0.0.77', permissions: ['command', 'network', 'file'] }
  },
  {
    id: BUILTIN_GITHUB_MCP_SERVER_ID,
    kind: 'mcp',
    titleKey: 'pluginMcpGithubTitle',
    descriptionKey: 'pluginMcpGithubDesc',
    group: 'recommended',
    systemManaged: true,
    serverIds: [BUILTIN_GITHUB_MCP_SERVER_ID],
    supplyChain: { source: 'remote-mcp', permissions: ['network', 'secret'] }
  },
  {
    id: 'vercel',
    kind: 'mcp',
    categories: ['developer'],
    titleKey: 'pluginMcpVercelTitle',
    descriptionKey: 'pluginMcpVercelDesc',
    group: 'recommended',
    sourceLabel: 'OAuth',
    statusTone: 'warning',
    serverIds: ['vercel'],
    oauth: {
      docsUrl: 'https://vercel.com/docs/agent-resources/vercel-mcp.md',
      permissionKeys: [
        'pluginOAuthVercelPermissionAccount',
        'pluginOAuthVercelPermissionProjects',
        'pluginOAuthVercelPermissionDeployments',
        'pluginOAuthVercelPermissionLogs'
      ],
      setupKeys: [
        'pluginOAuthSetupInstall',
        'pluginOAuthVercelSetupProject',
        'pluginOAuthSetupAuthorize',
        'pluginOAuthSetupRestart'
      ],
      noteKey: 'pluginOAuthVercelNote'
    },
    supplyChain: { source: 'remote-mcp', permissions: ['network', 'secret'] },
    mcpConfig: () =>
      buildRemoteOAuthMcpConfig({
        vercel: 'https://mcp.vercel.com'
      })
  },
  {
    id: 'supabase',
    kind: 'mcp',
    categories: ['developer'],
    titleKey: 'pluginMcpSupabaseTitle',
    descriptionKey: 'pluginMcpSupabaseDesc',
    group: 'recommended',
    sourceLabel: 'OAuth',
    statusTone: 'warning',
    serverIds: ['supabase'],
    originUrl: 'https://supabase.com/docs/guides/getting-started/mcp',
    oauth: {
      docsUrl: 'https://supabase.com/docs/guides/getting-started/mcp',
      permissionKeys: [
        'pluginOAuthSupabasePermissionProjects',
        'pluginOAuthSupabasePermissionDatabase',
        'pluginOAuthSupabasePermissionFunctions',
        'pluginOAuthSupabasePermissionStorage'
      ],
      setupKeys: [
        'pluginOAuthSetupInstall',
        'pluginOAuthSupabaseSetupScope',
        'pluginOAuthSetupAuthorize'
      ],
      noteKey: 'pluginOAuthSupabaseNote'
    },
    supplyChain: { source: 'remote-mcp', permissions: ['network', 'secret'] },
    mcpConfig: () =>
      buildRemoteOAuthMcpConfig({
        supabase: 'https://mcp.supabase.com/mcp'
      })
  },
  {
    id: 'tripo',
    kind: 'mcp',
    categories: ['design'],
    titleKey: 'pluginMcpTripoTitle',
    descriptionKey: 'pluginMcpTripoDesc',
    group: 'recommended',
    sourceLabel: 'OAuth',
    statusTone: 'warning',
    serverIds: ['tripo'],
    originUrl: 'https://studio.tripo3d.ai/mcp',
    oauth: {
      docsUrl: 'https://studio.tripo3d.ai/mcp',
      permissionKeys: [
        'pluginOAuthTripoPermissionAssets',
        'pluginOAuthTripoPermissionTasks',
        'pluginOAuthTripoPermissionCredits'
      ],
      setupKeys: [
        'pluginOAuthSetupInstall',
        'pluginOAuthSetupAuthorize',
        'pluginOAuthTripoSetupSkill'
      ],
      noteKey: 'pluginOAuthTripoNote'
    },
    supplyChain: { source: 'remote-mcp', permissions: ['network', 'secret'] },
    mcpConfig: () =>
      buildRemoteOAuthMcpConfig({
        tripo: 'https://msapi.tripo3d.ai/mcp'
      })
  },
  {
    id: 'context7',
    kind: 'mcp',
    categories: ['developer'],
    titleKey: 'pluginMcpContext7Title',
    descriptionKey: 'pluginMcpContext7Desc',
    group: 'recommended',
    mcpConfig: () =>
      buildMcpConfig(
        'context7',
        'npx',
        ['-y', '@upstash/context7-mcp@3.2.2']
      ),
    supplyChain: { source: 'mcp', packageName: '@upstash/context7-mcp', version: '3.2.2', permissions: ['command', 'network'] }
  },
  {
    id: 'sequential-thinking',
    kind: 'mcp',
    categories: ['developer'],
    titleKey: 'pluginMcpSequentialThinkingTitle',
    descriptionKey: 'pluginMcpSequentialThinkingDesc',
    group: 'recommended',
    mcpConfig: () =>
      buildMcpConfig(
        'sequential-thinking',
        'npx',
        ['-y', '@modelcontextprotocol/server-sequential-thinking@2025.12.18']
      ),
    supplyChain: { source: 'mcp', packageName: '@modelcontextprotocol/server-sequential-thinking', version: '2025.12.18', permissions: ['command'] }
  },
  {
    id: 'memory',
    kind: 'mcp',
    categories: ['productivity'],
    titleKey: 'pluginMcpMemoryTitle',
    descriptionKey: 'pluginMcpMemoryDesc',
    group: 'recommended',
    mcpConfig: () =>
      buildMcpConfig(
        'memory',
        'npx',
        ['-y', '@modelcontextprotocol/server-memory@2026.1.26']
      ),
    supplyChain: { source: 'mcp', packageName: '@modelcontextprotocol/server-memory', version: '2026.1.26', permissions: ['command', 'file'] }
  },
  {
    id: 'brave-search',
    kind: 'mcp',
    categories: ['search'],
    titleKey: 'pluginMcpBraveSearchTitle',
    descriptionKey: 'pluginMcpBraveSearchDesc',
    group: 'recommended',
    mcpConfig: () =>
      buildMcpConfig(
        'brave-search',
        'npx',
        ['-y', '@modelcontextprotocol/server-brave-search@0.6.2'],
        { env: { BRAVE_API_KEY: '' } }
      ),
    supplyChain: { source: 'mcp', packageName: '@modelcontextprotocol/server-brave-search', version: '0.6.2', permissions: ['command', 'network', 'secret'] }
  },
  {
    id: 'x-api',
    kind: 'mcp',
    categories: ['search'],
    titleKey: 'pluginMcpXApiTitle',
    descriptionKey: 'pluginMcpXApiDesc',
    mcpHeaderHintKey: 'pluginMcpXApiHeaderHint',
    group: 'recommended',
    mcpConfig: () => ({ servers: {
      'x-api': { ...buildRemoteMcpServer('https://api.x.com/mcp?read_only=true'), headers: { Authorization: '' }, enabled: false }
    } }),
    supplyChain: { source: 'remote-mcp', permissions: ['network', 'secret'] }
  },
  {
    id: 'ego-browser',
    kind: 'skill',
    categories: ['browser'],
    titleKey: 'pluginSkillEgoBrowserTitle',
    descriptionKey: 'pluginSkillEgoBrowserDesc',
    group: 'recommended',
    curatedPackageId: 'ego-browser',
    version: '2.2.1',
    originUrl: 'https://lite.ego.app/',
    supplyChain: { source: 'skill', permissions: ['command', 'network', 'file'] },
    skillInstructions:
      'Before any browser task, call ego_browser({ action: "skill" }) (or run `ego-browser skill`) and follow its live usage guide for the installed ego lite version. Use ego_browser({ action: "run", script }) to operate websites in ego lite using the user\'s logged-in sessions, task spaces, snapshots, screenshots, and seamless user handoff.'
  },
  {
    id: 'supabase',
    kind: 'skill',
    categories: ['development'],
    titleKey: 'pluginSkillSupabaseTitle',
    descriptionKey: 'pluginSkillSupabaseDesc',
    group: 'recommended',
    curatedPackageId: 'supabase',
    version: '0.1.9',
    originUrl: 'https://github.com/supabase/agent-skills',
    supplyChain: { source: 'skill', permissions: ['file', 'network'] },
    skillInstructions:
      'Follow the official Supabase skill guidelines: verify against supabase.com/changelog.md and MCP search_docs, enforce RLS and security checklists (avoid user_metadata in auth checks, use security_invoker views, pair USING and WITH CHECK), iterate with execute_sql or supabase db query before pulling migrations, and run advisors before committing schema changes.'
  },
  {
    id: 'tripo-studio-mcp',
    kind: 'skill',
    categories: ['design'],
    titleKey: 'pluginSkillTripoTitle',
    descriptionKey: 'pluginSkillTripoDesc',
    group: 'recommended',
    curatedPackageId: 'tripo-studio-mcp',
    version: '1.0.0',
    originUrl: 'https://github.com/Tripo-Developer/Tripo-Studio-MCP',
    supplyChain: { source: 'skill', permissions: ['file', 'network'] },
    skillInstructions:
      'Use with the connected Tripo 3D MCP server to generate, refine, segment, rig, animate, and export 3D models. Follow live tool schemas, space out asynchronous task polling, respect Tripo Studio account credit boundaries, verify local uploads and downloads, and decode Meshopt GLB exports when Blender compatibility requires it.'
  },
  {
    id: 'code-review',
    kind: 'skill',
    categories: ['development'],
    titleKey: 'pluginSkillReviewTitle',
    descriptionKey: 'pluginSkillReviewDesc',
    group: 'recommended',
    supplyChain: { source: 'skill', permissions: ['file'] },
    skillInstructions:
      'Use this skill when reviewing a code change. Prioritize correctness, regressions, security, performance, and missing tests. Lead with concrete findings and file references.'
  },
  {
    id: 'frontend-polish',
    kind: 'skill',
    categories: ['development'],
    titleKey: 'pluginSkillFrontendTitle',
    descriptionKey: 'pluginSkillFrontendDesc',
    group: 'recommended',
    supplyChain: { source: 'skill', permissions: ['file'] },
    skillInstructions:
      'Use this skill when improving UI. Preserve the product style, check responsive states, avoid generic layouts, and verify the result visually before handing it back.'
  },
  {
    id: 'bug-hunt',
    kind: 'skill',
    categories: ['development'],
    titleKey: 'pluginSkillBugTitle',
    descriptionKey: 'pluginSkillBugDesc',
    group: 'recommended',
    supplyChain: { source: 'skill', permissions: ['file', 'command'] },
    skillInstructions:
      'Use this skill when investigating bugs. Reproduce or narrow the symptom, trace the data flow, identify the smallest fix, and add focused verification where possible.'
  },
  {
    id: 'release-notes',
    kind: 'skill',
    categories: ['document'],
    titleKey: 'pluginSkillReleaseTitle',
    descriptionKey: 'pluginSkillReleaseDesc',
    group: 'recommended',
    supplyChain: { source: 'skill', permissions: ['file'] },
    skillInstructions:
      'Use this skill when preparing release notes. Group user-facing changes by outcome, call out migrations or risks, and keep wording concise and scannable.'
  }
]

export function recommendedMarketplaceItemIds(): string[] {
  return RECOMMENDED_ITEMS.map((item) => item.id)
}
