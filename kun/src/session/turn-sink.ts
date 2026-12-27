/**
 * `HarnessTurnSink` implementation bound to a Kun turn: protocol
 * drafts go through the shared draft emitter (the same emitter ACP uses —
 * it is already transport-agnostic), approvals resolve through the delegated
 * approval pipeline, user-input requests route into the `UserInputGate`.
 */
import type { ApprovalActionEnvelope } from '../contracts/approvals.js'
import { ApprovalActionEnvelopeSchema } from '../contracts/approvals.js'
import type { ApprovalRequest } from '../domain/approval.js'
import {
  createApprovalActionEnvelope,
  createApprovalRequest,
  safeApprovalActionSummary
} from '../domain/approval.js'
import { makeUserInputItem } from '../domain/item.js'
import type { SessionStore } from '../ports/session-store.js'
import type { ToolEffects } from '../ports/tool-host.js'
import { AcpDraftEmitter } from '../runtime/acp/acp-turn-emitter.js'
import { harnessTurnTiming } from '../runtime/harness-turn-timing.js'
import type {
  UserInputGate,
  UserInputQuestion,
  UserInputResolution
} from '../ports/user-input-gate.js'
import { awaitAbortableGate } from '../services/interactive-gate.js'
import type { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import type { TurnService } from '../services/turn-service.js'
import { settleUserInputResolution } from '../services/user-input-settlement.js'
import type {
  HarnessApprovalRequest,
  HarnessApprovalResponse,
  HarnessTurnSink,
  HarnessUserInputRequest,
  HarnessUserInputResponse
} from './harness-session.js'

export type KunTimelineTurnSinkDeps = {
  emitter: AcpDraftEmitter
  approve: (approval: ApprovalRequest) => Promise<'allow' | 'deny'>
  userInputGate?: UserInputGate
  turns?: Pick<TurnService, 'applyItem' | 'updateItem'>
  events?: Pick<RuntimeEventRecorder, 'record'>
  sessionStore?: SessionStore
  signal?: AbortSignal
  nowIso?: () => string
  threadId: string
  turnId: string
  workspace: string
  ids: { next(prefix: string): string }
  diagnostic?: (summary: string) => void
}

const APPROVAL_TOOL_NAMES: Record<HarnessApprovalRequest['kind'], string> = {
  command: 'command_execution',
  'file-change': 'file_change',
  permissions: 'permissions',
  tool: 'tool_call',
  other: 'harness_action'
}

const NESTED_TARGET_KEYS = ['command', 'cmd', 'path', 'file_path', 'filepath', 'cwd'] as const

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function approvalToolKind(
  kind: HarnessApprovalRequest['kind']
): 'command_execution' | 'file_change' | 'tool_call' | undefined {
  if (kind === 'command') return 'command_execution'
  if (kind === 'file-change') return 'file_change'
  if (kind === 'tool') return 'tool_call'
  return undefined
}

function approvalEffects(kind: HarnessApprovalRequest['kind']): ToolEffects {
  switch (kind) {
    case 'command':
      return { network: true, externalWrite: true, processExecution: true, guiAutomation: false }
    case 'file-change':
      return { network: false, externalWrite: true, processExecution: false, guiAutomation: false }
    case 'permissions':
    case 'tool':
    case 'other':
    default:
      return { network: true, externalWrite: true, processExecution: false, guiAutomation: false }
  }
}

function prepareApprovalArguments(detail: Record<string, unknown>): {
  arguments: Record<string, unknown>
  cwd?: string
  exactFileTargets?: string[]
} {
  const args: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(detail)) {
    if (typeof value === 'string' && !value.trim()) continue
    args[key] = value
  }
  if (isPlainRecord(detail.input)) {
    for (const key of NESTED_TARGET_KEYS) {
      if (args[key] !== undefined && args[key] !== null) continue
      const nested = detail.input[key]
      if (typeof nested === 'string' && nested.trim()) args[key] = nested
    }
  }
  const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : undefined
  const exactFileTargets =
    typeof detail.grantRoot === 'string' && detail.grantRoot.trim()
      ? [detail.grantRoot.trim()]
      : undefined
  return {
    arguments: args,
    ...(cwd ? { cwd } : {}),
    ...(exactFileTargets ? { exactFileTargets } : {})
  }
}

export class KunTimelineTurnSink implements HarnessTurnSink {
  private pending: Promise<void> = Promise.resolve()
  private failed = false
  private failure: unknown
  private disposed = false
  private readonly pendingUserInputs = new Set<string>()
  constructor(private readonly deps: KunTimelineTurnSinkDeps) {}

  emit(drafts: Parameters<AcpDraftEmitter['emitAll']>[0]): Promise<void> {
    if (this.disposed) return Promise.resolve()
    // Sampled on arrival: the emitter queue below delays persistence.
    harnessTurnTiming(this.deps.threadId, this.deps.turnId).observe(drafts)
    const next = this.pending.then(() => {
      if (this.failed) throw this.failure
      return this.deps.emitter.emitAll(drafts)
    })
    // Native transports deliver notifications synchronously. Observe rejected
    // writes here even when their caller cannot await, then fail flush rather
    // than finishing a successful turn with missing output.
    this.pending = next.catch((error) => { this.failed = true; this.failure = error })
    return next
  }

  async flush(): Promise<void> {
    await this.pending
    if (this.failed) {
      this.deps.emitter.dispose?.()
      throw this.failure
    }
    await this.deps.emitter.flush?.()
  }

  dispose(): void {
    this.disposed = true
    const gate = this.deps.userInputGate
    if (gate) {
      for (const inputId of this.pendingUserInputs) {
        gate.resolve(inputId, { status: 'cancelled' })
      }
      this.pendingUserInputs.clear()
    }
    this.deps.emitter.dispose?.()
  }

  async requestApproval(
    request: HarnessApprovalRequest
  ): Promise<HarnessApprovalResponse> {
    if (this.disposed || this.deps.signal?.aborted) return { decision: 'decline' }
    const toolName = APPROVAL_TOOL_NAMES[request.kind] ?? 'harness_action'
    const toolKind = approvalToolKind(request.kind)
    const prepared = prepareApprovalArguments(request.detail ?? {})
    const workspace = this.deps.workspace.trim()
    let action: ApprovalActionEnvelope
    try {
      if (!workspace) throw new Error('approval workspace is empty')
      action = ApprovalActionEnvelopeSchema.parse(
        createApprovalActionEnvelope({
          toolName,
          providerKind: 'delegation',
          ...(toolKind ? { toolKind } : {}),
          effects: approvalEffects(request.kind),
          arguments: prepared.arguments,
          workspace,
          ...(prepared.cwd ? { cwd: prepared.cwd } : {}),
          ...(prepared.exactFileTargets ? { exactFileTargets: prepared.exactFileTargets } : {}),
          reason: request.summary,
          requiresUserDecision: request.risky === true
        })
      )
    } catch (error) {
      this.deps.diagnostic?.(
        `approval request failed closed: ${error instanceof Error ? error.message : String(error)}`
      )
      return { decision: 'decline' }
    }
    const approval: ApprovalRequest = createApprovalRequest({
      id: this.deps.ids.next('approval'),
      threadId: this.deps.threadId,
      turnId: this.deps.turnId,
      toolName,
      summary: safeApprovalActionSummary(action),
      action
    })
    // Agent notifications and RPC requests arrive on separate paths. The
    // explanation already in flight must precede its confirmation card.
    await this.flush()
    if (this.disposed || this.deps.signal?.aborted) return { decision: 'decline' }
    const decision = await this.deps.approve(approval)
    return { decision: !this.disposed && !this.deps.signal?.aborted && decision === 'allow' ? 'accept' : 'decline' }
  }

  async requestUserInput(
    request: HarnessUserInputRequest
  ): Promise<HarnessUserInputResponse> {
    const gate = this.deps.userInputGate
    if (!gate || this.disposed || this.deps.signal?.aborted) return { cancelled: true }
    await this.flush()
    if (this.disposed || this.deps.signal?.aborted) return { cancelled: true }
    const questions: UserInputQuestion[] = request.questions?.length
      ? request.questions.map((question) => ({
          header: (question.header ?? request.prompt).slice(0, 120),
          id: question.id,
          question: question.question,
          options:
            question.options?.map((option) => ({
              label: option.label,
              description: option.description ?? ''
            })) ?? []
        }))
      : request.kind === 'select' && request.options?.length
        ? [
            {
              header: request.prompt.slice(0, 120),
              id: 'value',
              question: request.prompt,
              selectionMode: 'single',
              options: request.options.map((option) => ({
                label: option.label,
                description: ''
              }))
            }
          ]
        : [
            {
              header: request.prompt.slice(0, 120),
              id: 'answer',
              question: request.prompt,
              options: request.options?.map((option) => ({
                label: option.label,
                description: ''
              })) ?? [{ label: 'Continue', description: '' }]
            }
          ]
    const inputId = this.deps.ids.next('input')
    const itemId = this.deps.ids.next('item')
    // Arm the gate before publishing the item/event so a synchronous
    // subscriber handling `user_input_requested` can submit immediately.
    const pending = gate.request({
      id: inputId,
      threadId: this.deps.threadId,
      turnId: this.deps.turnId,
      itemId,
      prompt: request.prompt,
      questions
    })
    this.pendingUserInputs.add(inputId)

    const turns = this.deps.turns
    const events = this.deps.events
    const canPersist =
      typeof turns?.applyItem === 'function' &&
      typeof events?.record === 'function'
    let requestedSeq: number | undefined
    if (canPersist) {
      const item = makeUserInputItem({
        id: itemId,
        threadId: this.deps.threadId,
        turnId: this.deps.turnId,
        inputId,
        prompt: request.prompt,
        questions
      })
      try {
        await turns.applyItem(this.deps.threadId, item)
        const recorded = await events.record({
          kind: 'user_input_requested',
          threadId: this.deps.threadId,
          turnId: this.deps.turnId,
          itemId,
          inputId,
          status: 'pending',
          prompt: request.prompt,
          questions
        })
        requestedSeq = recorded?.seq
      } catch (error) {
        this.pendingUserInputs.delete(inputId)
        gate.resolve(inputId, { status: 'cancelled' })
        void pending.catch(() => undefined)
        throw error
      }
    }
    if (this.disposed) {
      gate.resolve(inputId, { status: 'cancelled' })
    }

    let resolution: UserInputResolution
    let claimedByConcurrentWriter = false
    let cancelAttempted = false
    const tryCancel = (): void => {
      cancelAttempted = true
      if (gate.resolve(inputId, { status: 'cancelled' }) === 'claimed') {
        claimedByConcurrentWriter = true
      }
    }
    try {
      resolution = this.deps.signal
        ? await awaitAbortableGate(
            pending,
            this.deps.signal,
            tryCancel,
            'cancelled while awaiting user input'
          )
        : await pending
    } catch {
      if (!cancelAttempted) tryCancel()
      if (claimedByConcurrentWriter) {
        void pending.catch(() => undefined)
      }
      resolution = { status: 'cancelled' }
    } finally {
      this.pendingUserInputs.delete(inputId)
    }

    if (canPersist && !claimedByConcurrentWriter) {
      const nowIso = this.deps.nowIso ?? (() => new Date().toISOString())
      if (this.deps.sessionStore && typeof turns.updateItem === 'function') {
        await settleUserInputResolution({
          turns,
          events,
          sessionStore: this.deps.sessionStore,
          threadId: this.deps.threadId,
          turnId: this.deps.turnId,
          itemId,
          inputId,
          prompt: request.prompt,
          questions,
          resolution,
          requestedSeq,
          nowIso,
          signal: this.deps.signal
        })
      } else {
        if (typeof turns.updateItem === 'function') {
          await turns.updateItem(this.deps.threadId, itemId, {
            status: resolution.status,
            finishedAt: nowIso(),
            ...(resolution.status === 'submitted' ? { answers: resolution.answers,
            ...(resolution.answeredBy ? { answeredBy: resolution.answeredBy } : {}) } : {})
          })
        }
        await events.record({
          kind: 'user_input_resolved',
          threadId: this.deps.threadId,
          turnId: this.deps.turnId,
          itemId,
          inputId,
          status: resolution.status,
          prompt: request.prompt,
          questions,
          ...(resolution.status === 'submitted' ? { answers: resolution.answers,
            ...(resolution.answeredBy ? { answeredBy: resolution.answeredBy } : {}) } : {})
        })
      }
    }

    if (resolution.status !== 'submitted') return { cancelled: true }
    const answers: Record<string, unknown> = {}
    for (const answer of resolution.answers) {
      answers[answer.id] = answer.values ?? answer.value ?? answer.label
    }
    return { answers }
  }

  diagnostic(summary: string): void {
    this.deps.diagnostic?.(summary)
  }
}
