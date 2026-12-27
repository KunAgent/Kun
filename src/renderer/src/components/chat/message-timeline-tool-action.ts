import type { ChatBlock, ToolBlock } from '../../agent/types'
import { displayedAcpToolKind } from '../../agent/tool-presentation'
import { isBridgedFastContextToolName } from './fast-context-card-copy'

type Translate = (key: string, opts?: Record<string, unknown>) => string

const ULTRA_ROLES = ['Explore', 'Alternatives', 'Review', 'Trace', 'Tests', 'Source', 'Counterpart', 'Risk'] as const

export function ultraActionKey(block: ToolBlock) {
  const { callId, toolName, ultraStage } = block.meta ?? {}
  if (typeof callId !== 'string' || block.meta?.bridgedHarnessId || block.meta?.externalSubagent) return
  if (toolName === 'verify_changes' && ultraStage === 'Verify' && callId.startsWith('call_kun_ultra_verify_')) return 'ultraVerify'
  if (toolName !== 'delegate_task') return
  if (callId.startsWith('call_kun_ultra_scope_') && typeof ultraStage === 'string' && ultraStage.trim()) return 'ultraScope'
  for (const role of ULTRA_ROLES) {
    if (ultraStage === `Ultra · ${role}` && callId.startsWith(`call_kun_ultra_${role.toLowerCase()}_`)) {
      return `ultra${role}` as const
    }
  }
}

const READ_TOOLS = new Set([
  'read', 'read_file', 'read_many_files', 'view_file', 'read_source_history', 'knowledge_read'
])
const SEARCH_TOOLS = new Set([
  'grep', 'grep_files', 'search_files', 'find', 'glob', 'fast_context', 'explore_agent',
  'web_search', 'search'
])
const EDIT_TOOLS = new Set([
  'write', 'write_file', 'edit', 'edit_file', 'apply_patch', 'multi_edit', 'str_replace', 'delete'
])
const RUN_TOOLS = new Set(['bash', 'shell', 'background_shell', 'execute'])
const LIST_TOOLS = new Set(['ls', 'list_dir', 'list'])
const DELEGATE_TOOLS = new Set(['delegate_task', 'generate_subagent', 'spawn_agent'])

/** Only the native tool identity is evidence of a Grok lookup, never a URL or summary. */
export function xGrokActionKey(block: ToolBlock): string | undefined {
  if (block.toolKind && block.toolKind !== 'tool_call') return undefined
  if (displayedAcpToolKind(block) || block.meta?.bridgedHarnessId) return undefined
  switch (block.meta?.toolName) {
    case 'x_search_posts': return 'toolBuiltinXSearchPosts'
    case 'x_get_thread': return 'toolBuiltinXGetThread'
    case 'x_get_user': return 'toolBuiltinXGetUser'
    default: return undefined
  }
}

const acpNames: Record<string, string> = {
  read: 'read', search: 'search', execute: 'shell', edit: 'edit', delete: 'edit', move: 'edit', 'fs.write': 'write'
}

export type LiveToolAction = 'read' | 'search' | 'edit' | 'run' | 'list' | 'delegate' | 'working'

/** Shared by the glyph and translated verb. Never match a title, path or command. */
export function toolLiveAction(block: ToolBlock): LiveToolAction {
  const acp = displayedAcpToolKind(block) ?? ''
  const toolName = acpNames[acp] ?? (typeof block.meta?.toolName === 'string'
    ? block.meta.toolName.trim().toLowerCase() : '')
  if (block.toolKind === 'command_execution') return 'run'
  if (READ_TOOLS.has(toolName)) return 'read'
  if (SEARCH_TOOLS.has(toolName)) return 'search'
  if (EDIT_TOOLS.has(toolName)) return 'edit'
  if (RUN_TOOLS.has(toolName)) return 'run'
  if (LIST_TOOLS.has(toolName)) return 'list'
  if (DELEGATE_TOOLS.has(toolName)) return 'delegate'
  // Use the named call, not the title or the legacy result payload of a historical card.
  if (xGrokActionKey(block) || isBridgedFastContextToolName(toolName)) return 'search'
  if (acp) {
    const presentation = block.meta?.toolPresentation as { name?: unknown; server?: unknown } | undefined
    if (isBridgedFastContextToolName(presentation?.name, presentation?.server)) return 'search'
  }
  return block.toolKind === 'file_change' ? 'edit' : 'working'
}

/** Short, action-only label. Raw arguments stay in the expandable process details. */
export function summarizeToolLiveAction(block: ToolBlock, t: Translate, action = toolLiveAction(block)): string {
  const ultra = block.status === 'running' && ultraActionKey(block)
  if (ultra) return `${t(ultra)} · Ultra`
  const xAction = xGrokActionKey(block)
  if (xAction) return t(xAction, { context: 'live' })
  // Localized fallbacks keep non-en/zh locales readable if the live keys are
  // not translated there yet.
  switch (action) {
    case 'read': return t('toolLiveActionRead', { defaultValue: t('toolBuiltinRead') })
    case 'search': return t('toolLiveActionSearch', { defaultValue: t('toolBuiltinGrep') })
    case 'edit': return t('toolLiveActionEdit', { defaultValue: t('toolBuiltinEdit') })
    case 'run': return t('toolLiveActionRun', { defaultValue: t('toolActionCommand') })
    case 'list': return t('toolLiveActionList', { defaultValue: t('toolBuiltinLs') })
    case 'delegate': return t('toolLiveActionDelegate', { defaultValue: t('toolActionTool') })
    case 'working': return t('toolLiveActionGeneric', { defaultValue: t('toolActionTool') })
  }
}

/** Never look beyond the current turn, including when a previous tool was interrupted. */
export function latestRunningTool(blocks: readonly ChatBlock[], turnId?: string): ToolBlock | undefined {
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index]
    if (block.kind === 'user' || (turnId && block.turnId && block.turnId !== turnId)) break
    if (block.kind === 'tool' && block.status === 'running' && (!turnId || block.turnId === turnId)) return block
  }
}

/** Project only a child's structured tool name, never its free-form label. */
export function liveProgressTool(parent: ToolBlock): ToolBlock {
  const child = parent.meta?.child as { activity?: { toolName?: unknown } } | undefined
  const name = child?.activity?.toolName
  const toolName = typeof name === 'string' ? name.trim().toLowerCase() : ''
  if (!toolName) return parent
  return {
    kind: 'tool',
    id: 'child-activity',
    summary: toolName,
    status: 'running',
    meta: { toolName }
  }
}
