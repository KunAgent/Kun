/**
 * Subagents of ACP Agents: OpenCode's `task` tool, oh-my-openagent's
 * `background_task` / `delegate_task` / `call_omo_agent` (and the follow-up
 * `background_output` / `background_cancel`), CodeMaker (an OpenCode fork)
 * Devin's `run_subagent` / `sidekick` (with `read_subagent`), OpenCode 2's
 * `subagent` and Antigravity's individual and swarm launches.
 *
 * ACP tool kinds are coarse. Match provider-specific launch names, metadata
 * and input shapes. Spawn calls get an `externalSubagent`
 * presentation; follow-up calls fold into their card instead of rendering as
 * rows. Steps come from projected OpenCode 2 updates or the local session
 * reader (opencode-child-sessions.ts) when available.
 */
import {
  EXTERNAL_SUBAGENT_META_KEY,
  clipExternalText,
  externalSubagentThreadId,
  isTerminalExternalSubagentStatus,
  type ExternalSubagentPresentation,
  type ExternalSubagentSource,
  type ExternalSubagentStatus
} from '../../contracts/external-subagent.js'
import type { TurnItem } from '../../contracts/items.js'
import type { AcpEventMapper } from './acp-event-mapper.js'
import type { SessionUpdate } from './acp-schema.js'
import type { RuntimeEventDraft } from '../../services/runtime-event-recorder.js'

const UPDATE_INTERVAL_MS = 1_000
const BACKGROUND_LAUNCH = /background task launched|^\s*task id:\s*bg_/im
const SPAWN_NAMES = /^(task|delegate_task|background_task|call_omo_agent|run_subagent|sidekick)$/i

export type AcpSubagentTrackerContext = {
  threadId: string
  turnId: string
  source: ExternalSubagentSource
  /** Whether a child-session reader mirrors steps into side threads. */
  mirrorSteps: boolean
  toolMeta?: (callId: string) => unknown
  createChildMapper?: (threadId: string) => AcpEventMapper
  nowMs?: () => number
  nowIso?: () => string
}

export type AcpSubagentCard = {
  callId: string
  presentation: ExternalSubagentPresentation
  item: TurnItem
  taskId?: string
  sessionId?: string
  startedMs: number
  lastEmitMs: number
}

type ToolItem = Extract<TurnItem, { kind: 'tool_call' | 'tool_result' }>

type Wire = { kind?: string; title?: string; name?: string; input: Record<string, unknown>; output: Record<string, unknown>; text: string }

export class AcpSubagentTracker {
  private readonly cards = new Map<string, AcpSubagentCard>()
  private readonly projected = new Map<string, SessionUpdate[]>()
  private projectedBytes = 0
  /** Folded follow-up calls: call id → the cards it targets (empty = unknown yet). */
  private readonly followUps = new Map<string, 'output' | 'cancel' | 'read'>()
  private readonly nowMs: () => number
  private readonly nowIso: () => string

  constructor(private readonly ctx: AcpSubagentTrackerContext) {
    this.nowMs = ctx.nowMs ?? Date.now
    this.nowIso = ctx.nowIso ?? (() => new Date().toISOString())
  }

  get source(): ExternalSubagentSource {
    return this.ctx.source
  }

  /** Decorate spawn calls, fold follow-ups, pass everything else through. */
  decorate(drafts: RuntimeEventDraft[]): RuntimeEventDraft[] {
    const out: RuntimeEventDraft[] = []
    for (const draft of drafts) {
      const item = 'item' in draft ? draft.item as TurnItem | undefined : undefined
      if (!item || (item.kind !== 'tool_call' && item.kind !== 'tool_result')) {
        out.push(draft)
        continue
      }
      const wire = readWire(item)
      const card = this.cards.get(item.callId) ?? this.detectSpawn(item, wire)
      if (card) {
        if (this.source === 'opencode2' && item.kind === 'tool_result') {
          const metadata = recordOf(wire.output.metadata)
          const id = text(metadata.sessionID) ?? text(metadata.sessionId)
          if (id && id.length <= 256) out.push(...this.replayChild(card, id))
        }
        out.push({ ...draft, item: this.decorateSpawn(card, item, wire) } as RuntimeEventDraft)
        continue
      }
      if (this.source === 'antigravity') {
        out.push(draft)
        continue
      }
      const followUp = this.followUps.get(item.callId) ?? this.detectFollowUp(wire)
      if (!followUp) {
        out.push(draft)
        continue
      }
      this.followUps.set(item.callId, followUp)
      if (item.kind === 'tool_result') out.push(...this.applyFollowUp(followUp, wire))
    }
    return out
  }

  // OpenCode 2 projects child traffic into the root session. The authoritative
  // sessionID arrives on the result, so never guess a parent from a title or order.
  projectChild(child: unknown, update: SessionUpdate): RuntimeEventDraft[] {
    const meta = recordOf(child)
    const id = text(meta.id)
    if (!this.ctx.createChildMapper || !id || id.length > 256 || meta.depth !== 1) return []
    if (!['tool_call', 'tool_call_update', 'agent_message_chunk'].includes(update.sessionUpdate)) return []
    const size = Buffer.byteLength(JSON.stringify(update))
    const pending = this.projected.get(id) ?? []
    if (pending.length >= 512 || this.projectedBytes + size > 2 * 1024 * 1024) return []
    this.projectedBytes += size
    pending.push(update)
    this.projected.set(id, pending)
    return []
  }

  private replayChild(card: AcpSubagentCard, id: string): RuntimeEventDraft[] {
    const updates = this.projected.get(id)
    if (!updates || !this.ctx.createChildMapper || isTerminalExternalSubagentStatus(card.presentation.status)) return []
    this.projected.delete(id)
    const childThreadId = externalSubagentThreadId(this.ctx.threadId, card.callId)
    const mapper = this.ctx.createChildMapper(childThreadId)
    const steps = [...updates.flatMap((update) => mapper.apply(update)), ...mapper.flush()]
      .filter((draft) => 'item' in draft && draft.item && draft.kind !== 'assistant_text_delta')
    if (!steps.length) return []
    this.bindSession(card, id)
    const tools = new Set(updates.flatMap((entry) => 'toolCallId' in entry ? [entry.toolCallId] : []))
    // The emitter must create the side thread before its items, then settle it last.
    return [...this.update(card, { childThreadId, steps: tools.size }, true), ...steps]
  }

  /** Running cards whose steps can be mirrored. */
  openCards(): AcpSubagentCard[] {
    return [...this.cards.values()].filter((card) =>
      card.presentation.childThreadId && !isTerminalExternalSubagentStatus(card.presentation.status))
  }

  bindSession(card: AcpSubagentCard, sessionId: string): void {
    card.sessionId = sessionId
    card.presentation = { ...card.presentation, nativeId: sessionId }
  }

  /** Progress from the child-session reader; returns the parent card update, if due. */
  progress(card: AcpSubagentCard, patch: Partial<ExternalSubagentPresentation>): RuntimeEventDraft[] {
    return this.update(card, patch, false)
  }

  private detectSpawn(item: ToolItem, wire: Wire): AcpSubagentCard | undefined {
    const agy = this.source === 'antigravity'
    const input = agy ? antigravityLaunch(wire, this.ctx.toolMeta?.(item.callId)) : wire.input
    if (!input) return undefined
    const named = agy || [wire.name, wire.title].some((value) => value && (SPAWN_NAMES.test(value.trim()) ||
      (this.source === 'opencode2' && value.trim() === 'subagent')))
    const prompt = text(input.prompt) ?? text(input.task) ?? text(input.instructions)
    const profile = text(input.subagent_type) ?? text(input.agent) ?? text(input.profile) ?? text(input.profile_name) ?? text(input.category)
    const omo = Array.isArray(input.load_skills)
    if ((!prompt && !(agy && item.kind === 'tool_result')) || !(profile || omo || named)) return undefined
    const detached = input.run_in_background === true || input.is_background === true || input.background === true ||
      /^(background_task|delegate_task)$/i.test(wire.title ?? '')
    const presentation: ExternalSubagentPresentation = {
      version: 1,
      source: this.ctx.source,
      ...(this.ctx.mirrorSteps ? { childThreadId: externalSubagentThreadId(this.ctx.threadId, item.callId) } : {}),
      profile: clipExternalText(profile, 200) ?? (/sidekick/i.test(wire.title ?? '') ? 'sidekick' : 'general'),
      ...optional('label', clipExternalText(text(input.description) ?? firstLine(prompt ?? '') ?? wire.title, 500)),
      ...optional('model', clipExternalText(input.model, 200)),
      status: 'running',
      ...(detached ? { detached: true } : {}),
      steps: 0,
      startedAt: this.nowIso()
    }
    const card: AcpSubagentCard = { callId: item.callId, presentation, item, startedMs: this.nowMs(), lastEmitMs: 0 }
    this.cards.set(item.callId, card)
    return card
  }

  private decorateSpawn(card: AcpSubagentCard, item: ToolItem, wire: Wire): TurnItem {
    if (item.kind === 'tool_result' && !isTerminalExternalSubagentStatus(card.presentation.status)) {
      const metadata = recordOf(wire.output.metadata)
      const v2 = this.source === 'opencode2'
      const agy = this.source === 'antigravity'
      const outputText = v2 ? wire.text.trim().replace(/^<subagent\b[^>]*>([\s\S]*)<\/subagent>$/, '$1') : wire.text
      const sessionId = agy ? text(wire.output.conversation_id) : text(metadata.sessionID) ?? text(metadata.sessionId) ??
        /session[_ ]id:\s*`?(ses_[A-Za-z0-9]+)/i.exec(outputText)?.[1]
      if (sessionId && sessionId.length <= 256 && !card.sessionId) this.bindSession(card, sessionId)
      const model = text(recordOf(metadata.model).modelID) ?? text(metadata.model) ?? text(wire.output.model)
      const reported = text(agy ? wire.output.status : v2 ? metadata.status : undefined)?.toLowerCase()
      const failed = item.isError || reported === 'failed' || reported === 'error'
      const cancelled = reported === 'cancelled' || reported === 'canceled' || reported === 'aborted'
      const launched = reported === 'running' || (reported !== 'completed' &&
        (agy ? card.presentation.detached === true : BACKGROUND_LAUNCH.test(outputText)))
      const taskId = /task id:\s*`?(bg_[A-Za-z0-9]+)/i.exec(outputText)?.[1]
      if (taskId) card.taskId = taskId
      if (item.status === 'aborted' || cancelled) {
        card.presentation = {
          ...card.presentation, status: 'aborted', durationMs: Math.max(0, this.nowMs() - card.startedMs),
          ...(item.status === 'aborted' ? { endedWithTurn: true } : {})
        }
      } else if (!failed && launched) {
        card.presentation = { ...card.presentation, detached: true, ...optional('model', clipExternalText(model, 200)) }
      } else {
        card.presentation = {
          ...card.presentation,
          status: failed ? 'failed' : 'completed',
          ...optional(failed ? 'error' : 'summary', clipExternalText(cleanResult(outputText), failed ? 1000 : 4000)),
          ...optional('model', clipExternalText(model, 200)),
          ...(Array.isArray(metadata.summary) ? { steps: metadata.summary.length } : {}),
          durationMs: Math.max(0, this.nowMs() - card.startedMs)
        }
      }
    }
    card.item = withPresentation(item, card.presentation)
    return card.item
  }

  private detectFollowUp(wire: Wire): 'output' | 'cancel' | 'read' | undefined {
    const name = (wire.name ?? wire.title ?? '').trim()
    const input = wire.input
    if (/^background_output$/i.test(name) || (typeof input.task_id === 'string' && /^bg_/.test(input.task_id))) return 'output'
    if (/^background_cancel$/i.test(name) || (input.all === true && Object.keys(input).length <= 2)) return 'cancel'
    if (/^read_subagent$/i.test(name)) return 'read'
    return undefined
  }

  private applyFollowUp(kind: 'output' | 'cancel' | 'read', wire: Wire): RuntimeEventDraft[] {
    const input = wire.input
    const taskId = text(input.task_id) ?? text(input.taskId)
    const running = [...this.cards.values()].filter((card) => !isTerminalExternalSubagentStatus(card.presentation.status))
    const targets = taskId
      ? [...this.cards.values()].filter((card) => card.taskId === taskId)
      : kind === 'cancel' && input.all === true
        ? running.filter((card) => card.presentation.detached)
        : running.length === 1 ? running : []
    return targets.flatMap((card) => {
      if (kind === 'cancel') return this.update(card, { status: 'aborted', closedByParent: true }, true)
      const patch: Partial<ExternalSubagentPresentation> = { progressChecks: (card.presentation.progressChecks ?? 0) + 1 }
      const status = /\|\s*status\s*\|\s*\**\s*([a-z_]+)/i.exec(wire.text)?.[1]?.toLowerCase()
      const mapped: ExternalSubagentStatus | undefined = status === 'completed' ? 'completed'
        : status === 'error' || status === 'failed' ? 'failed'
          : status === 'cancelled' || status === 'canceled' ? 'aborted' : undefined
      if (mapped) patch.status = mapped
      const lastTool = /\|\s*last tool\s*\|\s*`?([^|`]+?)`?\s*\|/i.exec(wire.text)?.[1]
      if (lastTool && !mapped) patch.activity = clipExternalText(lastTool, 160)
      const sessionId = /\|\s*session id\s*\|\s*`?(ses_[A-Za-z0-9]+)/i.exec(wire.text)?.[1]
      if (sessionId && !card.sessionId) this.bindSession(card, sessionId)
      return this.update(card, patch, true)
    })
  }

  private update(card: AcpSubagentCard, patch: Partial<ExternalSubagentPresentation>, force: boolean): RuntimeEventDraft[] {
    if (isTerminalExternalSubagentStatus(card.presentation.status) && !patch.progressChecks) return []
    const now = this.nowMs()
    if (patch.status && isTerminalExternalSubagentStatus(patch.status)) patch.durationMs ??= Math.max(0, now - card.startedMs)
    card.presentation = { ...card.presentation, ...patch }
    if (!force && !patch.status && now - card.lastEmitMs < UPDATE_INTERVAL_MS) return []
    card.lastEmitMs = now
    card.item = withPresentation(card.item, card.presentation)
    return [{ kind: 'item_updated', threadId: this.ctx.threadId, turnId: this.ctx.turnId, itemId: card.item.id, item: card.item }]
  }
}

function antigravityLaunch(wire: Wire, rawMeta: unknown): Record<string, unknown> | undefined {
  const meta = recordOf(rawMeta)
  if (meta.is_mcp_tool_call === true || (wire.kind && wire.kind !== 'other')) return undefined
  const swarm = recordOf(recordOf(meta.antigravity).swarm)
  const title = /^Run(?:ning)? (start_subagent|invoke_subagent|swarm)\??$/.exec(wire.title?.trim() ?? '')?.[1]
  const input = wire.input
  const tool = text(swarm.tool) ?? title
  if (tool === 'swarm') {
    if ((text(swarm.action) ?? text(input.action))?.toLowerCase() !== 'add') return undefined
    const task = Array.isArray(input.tasks) ? text(input.tasks[0]) : undefined
    return { agent: input.role ?? input.name, prompt: text(input.brief) ?? task ?? text(input.name) ?? title,
      model: input.model, background: true }
  }
  if (tool !== 'start_subagent' && tool !== 'invoke_subagent') return undefined
  // Older clients launch several roles under one call id, without per-role outcomes.
  const launches = Array.isArray(input.Subagents) ? input.Subagents.slice(0, 64).map(recordOf) : [input]
  const roles = launches.map((entry) => text(entry.Role)).filter(Boolean).join(', ')
  return { agent: roles, prompt: launches.length > 1 ? roles : text(launches[0]?.Prompt) ?? text(input.prompt) ?? roles,
    model: input.model, background: tool === 'start_subagent' || input.background === true }
}

function readWire(item: TurnItem): Wire {
  const itemMeta = 'meta' in item ? recordOf(item.meta) : {}
  const meta = recordOf(itemMeta.toolPresentation ?? itemMeta.delegatedTool)
  const args = item.kind === 'tool_call' ? recordOf(item.arguments) : {}
  const input = recordOf(meta.input ?? args.rawInput)
  const output = recordOf(meta.output)
  const resultText = item.kind === 'tool_result'
    ? typeof item.output === 'string' ? item.output : text(recordOf(item.output).text)
    : undefined
  return {
    ...optional('kind', text(meta.kind) ?? text(args.kind)),
    ...optional('title', text(meta.title) ?? text(args.title)),
    ...optional('name', text(meta.name)),
    input,
    output,
    text: text(meta.text) ?? resultText ?? text(output.output) ?? text(output.error) ?? text(output.result) ?? ''
  }
}

/** The subagent's own answer: OpenCode wraps it in task_result and appends task_metadata. */
function cleanResult(value: string): string {
  const wrapped = /<task_result>([\s\S]*?)<\/task_result>/i.exec(value)?.[1]
  return (wrapped ?? value)
    .replace(/<task_metadata>[\s\S]*?<\/task_metadata>/gi, '')
    .replace(/^task_id:.*$/gim, '')
    .trim()
}

function withPresentation(item: TurnItem, presentation: ExternalSubagentPresentation): TurnItem {
  const meta = 'meta' in item && item.meta ? item.meta : {}
  return { ...item, meta: { ...meta, [EXTERNAL_SUBAGENT_META_KEY]: presentation } } as TurnItem
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function firstLine(value: string): string | undefined {
  return value.split('\n').map((line) => line.trim()).find(Boolean)
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V }
}
