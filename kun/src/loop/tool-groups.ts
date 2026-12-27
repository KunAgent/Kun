import { projectToolSnapshot } from '../cache/tool-catalog-fingerprint.js'
import type { TurnItem } from '../contracts/items.js'
import type { ModelToolSpec } from '../ports/model-client.js'
import type { ToolHostContext } from '../ports/tool-host.js'

export const GROUP_LOADER = 'load_tool_groups'
export const GROUP_PROVIDER = 'kun-tool-groups'

// Only known host providers are eligible. Never infer a capability from a tool
// name alone: an extension or MCP server can have a similarly named tool.
const modules = [
  { id: 'office', providers: ['built-in:officecli'], intent: /\b(?:office|word|excel|docx?|xlsx?)\b|文档|表格/i },
  { id: 'slides', providers: ['built-in:ppt-deck', 'gui:ppt-board'], intent: /\b(?:pptx?|slides?|presentations?|powerpoint)\b|幻灯|演示文稿/i },
  { id: 'media', providers: ['image:imageGen', 'audio:speechGen', 'audio:musicGen', 'video:videoGen'], intent: /\b(?:images?|videos?|audio|music|speech)\b|图片|图像|生成图|绘图|视频|音乐|语音|音频/i },
  { id: 'visuals', providers: ['gui:chart', 'gui:gen-ui', 'gui:conversation-visualization', 'gui:diagram-visualization', 'built-in:component-design'], intent: /\b(?:diagrams?|visuali[sz](?:e[ds]?|ing|ations?)|charts?|widgets?|prototypes?|dashboards?)\b|图表|画图|可视化|原型|设计|看板/i },
  { id: 'browser', providers: ['gui:browserUse', 'built-in:ego-browser', 'gui:computerUse'], intent: /\b(?:browsers?|screenshots?|playwright)\b|https?:\/\/|浏览器|网页|截图/i },
  { id: 'cloud', providers: ['gui:colab'], intent: /\b(?:colab|notebooks?|ipynb|gpus?)\b|笔记本|训练/i },
  { id: 'github', providers: ['built-in:github-app'], intent: /\b(?:github|pull requests?|prs?|issues?)\b|拉取请求/i },
  { id: 'mail', providers: ['built-in:gmail'], intent: /\b(?:gmail|e-?mails?|mail)\b|邮件|邮箱/i },
  { id: 'workers', providers: ['delegation:ade-manager', 'delegation:agent-dispatch'], intent: /\b(?:workers?|dispatch(?:ing|ed)?|multi[ -]?agents?|worktrees?)\b|并行|派发|分派|协作|多智能体/i }
] as const
export const groupIds = modules.map(group => group.id)
const byProvider = new Map<string, typeof modules[number]>(modules.flatMap(group => group.providers.map(key => [key, group] as const)))

export function canLoadToolGroups(c: ToolHostContext): boolean {
  return c.clientSurface === 'gui' && c.threadMode === 'agent' && c.agentSurface === 'code' &&
    (!c.harnessId || c.harnessId === 'kun') && c.workspaceMode !== 'ade' && !c.executionUnitKind &&
    !c.fastContext && !c.guiPlan && !c.guiDesignMode && !c.guiDesignArtifact && !c.guiDesignCanvas &&
    !c.guiExcalidrawCanvas && !c.messageSource && !c.roomAgent && !c.imContext && !c.subagentResume &&
    !c.canvasBrowserRequestId && c.orchestration !== 'graph' && !c.attachmentAliases?.length &&
    ['auto', 'on-request', 'suggest'].includes(c.approvalPolicy)
}

function isToolGroupLoader(t: ModelToolSpec): boolean {
  return t.name === GROUP_LOADER && t.providerKind === 'built-in' && t.providerId === GROUP_PROVIDER &&
    t.sideEffect === 'read-only' && t.toolKind === 'tool_call'
}

export function parseGroupIds(input: unknown): string[] | undefined {
  if (!Array.isArray(input) || !input.length || input.length > groupIds.length ||
      !input.every(id => groupIds.some(known => known === id))) return
  return [...new Set<string>(input)]
}

/** This is a projection, not a permission grant. The loader cannot invoke a
 * nested tool or supply schemas. Every subsequent call uses normal dispatch. */
export function presentToolGroups(tools: ModelToolSpec[], live: readonly ModelToolSpec[], scope?: {
  turnId: string; prompt: string; history: readonly TurnItem[]; collaboration?: boolean
}): ModelToolSpec[] {
  if (!tools.some(isToolGroupLoader)) return tools
  const direct = tools.filter(t => !isToolGroupLoader(t))
  const available = new Map(live.map(t => [t.name, t]))
  const admitted = direct.filter(t => {
    if (!byProvider.has(`${t.providerKind}:${t.providerId}`)) return true
    const current = available.get(t.name)
    return current?.providerKind === t.providerKind && current?.providerId === t.providerId
  })
  if (!scope || !live.some(isToolGroupLoader)) return admitted
  const enabled = new Set<string>()
  if (scope.collaboration) enabled.add('workers')
  for (const group of modules) if (group.intent.test(scope.prompt)) enabled.add(group.id)
  let hasRequests = false
  for (const item of scope.history) {
    if (item.turnId !== scope.turnId || item.kind !== 'tool_result' || item.toolName !== GROUP_LOADER ||
        item.status !== 'completed' || item.isError) continue
    const names = parseGroupIds((item.output as { requestedGroups?: unknown } | null)?.requestedGroups)
    if (names) hasRequests = true
    for (const name of names ?? []) enabled.add(name)
  }
  const groups = new Map<string, string[]>()
  const candidates = new Map<ModelToolSpec, string>()
  for (const tool of admitted) {
    const group = byProvider.get(`${tool.providerKind}:${tool.providerId}`)
    if (!group) continue
    if (scope.prompt.includes(tool.name)) enabled.add(group.id)
    candidates.set(tool, group.id)
    const names = groups.get(group.id) ?? []
    names.push(tool.name)
    groups.set(group.id, names)
  }
  // Avoid a new round for small catalogs or for tasks using all the groups.
  if (candidates.size < 4 || (!hasRequests && [...groups.keys()].every(id => enabled.has(id)))) return admitted
  const ids = [...groups.keys()].sort()
  const index = ids.map(id => `${id}: ${groups.get(id)!.sort().join(', ')}`).join('; ')
  if (index.length > 4096) return admitted
  // Keep the index constant as groups activate; only the newly requested
  // schemas change. Do not move the stable core when a module is added.
  const presented = admitted.filter(t => !candidates.has(t))
  const loader = tools.find(isToolGroupLoader)!
  presented.push(projectToolSnapshot(loader, JSON.stringify([ids, index]), () => ({ ...loader, description: `${loader.description} ${index}.`,
    inputSchema: { ...loader.inputSchema, properties: { groups: { type: 'array', minItems: 1,
      maxItems: ids.length, items: { type: 'string', enum: ids } } } } })))
  // In insertion order: further activations append, even when a new group
  // would sort before a group requested in an earlier step.
  for (const id of enabled) {
    for (const [tool, group] of candidates) if (group === id) presented.push(tool)
  }
  return presented
}
