import type { ReactElement } from 'react'
import type { ReviewTarget } from '../../agent/types'
import { SWARM_PREFIX } from '../../../../../kun/src/shared/swarm-command'

export function swarmCommandHint(graphEnabled: boolean, mode: 'agent' | 'plan' | 'auto') {
  if (!graphEnabled) return 'swarm.enableGraph'
  if (mode !== 'agent') return 'swarm.requireAgent'
  return 'swarm.description'
}
export type SwarmCommandHint = ReturnType<typeof swarmCommandHint>

export type BuiltinSlashCommandId = 'new' | 'plan' | 'goal' | 'swarm' | 'research' | 'review' | 'compact' | 'fork' | 'archive' | 'restore' | 'btw'

/**
 * Window event dispatched when another surface (such as the command
 * palette) wants the composer textarea focused without sending.
 */
export const COMPOSER_FOCUS_REQUEST_EVENT = 'kun:focus-composer'

/**
 * Canonical composer text each builtin slash command inserts when
 * activated from the command palette. Trailing spaces keep inline-argument
 * commands (goal, research, btw) in their argument-taking form; the send
 * path's existing parsers interpret the text exactly like typed input.
 */
export const CANONICAL_SLASH_COMMAND_TEXT: Record<BuiltinSlashCommandId, string> = {
  new: '/new',
  plan: '/plan',
  goal: '/goal ',
  swarm: SWARM_PREFIX,
  research: '/research ',
  review: '/review',
  compact: '/compact',
  fork: '/fork',
  archive: '/archive',
  restore: '/restore',
  btw: '/btw '
}
export type SkillSlashCommandId = `skill:${string}`
export type HarnessSlashCommandId = `harness:${string}`
export type SlashCommandId = BuiltinSlashCommandId | SkillSlashCommandId | HarnessSlashCommandId

export type SlashCommand = {
  id: SlashCommandId
  kind?: 'builtin' | 'skill' | 'harness'
  title: string
  description: string
  keywords: string[]
  icon: ReactElement
  badge?: string
  scopeLabel?: string
  skillPrompt?: string
  /**
   * Harness-native command text sent verbatim on selection. The
   * runtime must receive the exact `/<name>` — the composer never rewrites
   * or expands it.
   */
  nativeText?: string
  disabled?: boolean
}

export type CompactCommand = {
  reason?: string
}

export type GoalCommand =
  | { action: 'menu' }
  | { action: 'set'; objective: string }
  | { action: 'pause' | 'resume' | 'clear' }

export const COMPACT_COMMAND_ALIASES = [
  'compact',
  'compress',
  'summarize',
  'summary',
  '压缩会话',
  '总结会话',
  '压缩',
  '总结'
]

export const NEW_COMMAND_ALIASES = [
  'new',
  'new-chat',
  'new-thread',
  '新会话',
  '新建会话'
]

export const REVIEW_COMMAND_ALIASES = [
  'review',
  'code-review',
  'codereview',
  '审查',
  '代码审查'
]

export const RESEARCH_COMMAND_ALIASES = [
  'research',
  'deepresearch',
  'deep-research',
  'deep_research'
]

/**
 * A Chinese input method types `、` (or the full-width `／`) for the slash key,
 * so both open the command menu too. Picking a command applies it by id, and
 * text that never picks one is sent as typed.
 */
const SLASH_TRIGGERS = ['/', '、', '／']

export function getSlashQuery(input: string): string | null {
  const trimmed = input.trimStart()
  if (!SLASH_TRIGGERS.some((trigger) => trimmed.startsWith(trigger))) return null
  if (/\s/.test(trimmed)) return null
  return trimmed.slice(1).toLowerCase()
}

export function getGoalPanelDraftObjective(input: string, goalPanelOpen: boolean): string {
  const objective = input.trim()
  if (!goalPanelOpen || objective.length === 0 || objective.startsWith('/')) return ''
  return objective
}

export function parseCompactCommand(input: string): CompactCommand | null {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return null
  const body = trimmed.slice(1).trimStart()
  const lowerBody = body.toLowerCase()
  for (const alias of COMPACT_COMMAND_ALIASES) {
    const lowerAlias = alias.toLowerCase()
    if (lowerBody !== lowerAlias && !isSlashAliasMatch(lowerBody, lowerAlias)) continue
    const reason = body.slice(alias.length).trim()
    return reason ? { reason } : {}
  }
  return null
}

export function parseNewCommand(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return false
  const body = trimmed.slice(1).trimStart()
  const lowerBody = body.toLowerCase()
  return NEW_COMMAND_ALIASES.some((alias) => lowerBody === alias.toLowerCase())
}

export function parseGoalCommand(input: string): GoalCommand | false {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/goal')) return false
  const rest = trimmed.slice(5)
  if (rest.length > 0 && !/^\s/.test(rest)) return false
  const body = rest.trim()
  if (!body) return { action: 'menu' }
  const lowered = body.toLowerCase()
  if (lowered === 'pause') return { action: 'pause' }
  if (lowered === 'resume') return { action: 'resume' }
  if (lowered === 'clear') return { action: 'clear' }
  return { action: 'set', objective: body }
}

export function parseReviewCommand(input: string): ReviewTarget | false {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return false
  const body = trimmed.slice(1).trimStart()
  const lowerBody = body.toLowerCase()
  let rest: string | null = null
  for (const alias of REVIEW_COMMAND_ALIASES) {
    const lowerAlias = alias.toLowerCase()
    if (lowerBody === lowerAlias) {
      rest = ''
      break
    }
    if (isSlashAliasMatch(lowerBody, lowerAlias)) {
      rest = body.slice(alias.length).trim()
      break
    }
  }
  if (rest == null) return false
  if (!rest) return { kind: 'uncommittedChanges' }
  const [verb = '', ...parts] = rest.split(/\s+/)
  const value = parts.join(' ').trim()
  switch (verb.toLowerCase()) {
    case 'base':
    case 'branch':
    case 'against':
      return value ? { kind: 'baseBranch', branch: value } : { kind: 'custom', instructions: rest }
    case 'commit':
      return value ? { kind: 'commit', sha: value } : { kind: 'custom', instructions: rest }
    default:
      return { kind: 'custom', instructions: rest }
  }
}

export function parseResearchCommand(input: string): string | null | false {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return false
  const body = trimmed.slice(1).trimStart()
  const lowerBody = body.toLowerCase()
  for (const alias of RESEARCH_COMMAND_ALIASES) {
    const lowerAlias = alias.toLowerCase()
    if (lowerBody === lowerAlias) return null
    if (isSlashAliasMatch(lowerBody, lowerAlias)) {
      const topic = body.slice(alias.length).trim()
      return topic || null
    }
  }
  return false
}

export function buildResearchPrompt(template: string, topic: string | null): string {
  const normalizedTopic = topic?.trim()
  return normalizedTopic ? template.replace('{{topic}}', normalizedTopic) : template
}

function isSlashAliasMatch(body: string, alias: string): boolean {
  if (!body.startsWith(alias)) return false
  const next = body.at(alias.length)
  return next != null && /\s/.test(next)
}

/**
 * Returns the seed text for a `/btw <question>` command, or `null`
 * if the input is not a `/btw` command. The renderer's slash menu
 * only matches single-word commands; this mirrors the existing
 * `parseGuiPlanCommand` interception that runs at send time so the
 * user can pass a question inline.
 */
export function parseBtwCommand(input: string): string | null | false {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/btw')) return false
  // The `/btw` token must be standalone (followed by whitespace or end).
  const rest = trimmed.slice(4)
  if (rest.length > 0 && !/^\s/.test(rest)) return false
  const question = rest.trim()
  return question.length > 0 ? question : null
}
