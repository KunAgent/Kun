import type { HarnessGatewayBinding } from '../contracts/harness-gateway-binding.js'
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { applyPosixMode } from '../security/posix-permissions.js'
import {
  ModelReasoningEffort,
  SubagentProfileConfig,
  SubagentToolPolicy,
  type SubagentMode,
  type SubagentsCapabilityConfig
} from '../contracts/capabilities.js'
import {
  ApprovalPolicySchema,
  ApprovalReviewerSchema,
  DEFAULT_APPROVAL_REVIEWER,
  SandboxModeSchema,
  type ApprovalPolicy,
  type ApprovalReviewer,
  type SandboxMode
} from '../contracts/policy.js'
import type { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import type { UsageSnapshot } from '../contracts/usage.js'
import type { TurnClientSurface } from '../contracts/turns.js'
import type { HarnessCredentialMode, HarnessId } from '../contracts/harness.js'
import type { ThreadExecutionUnit } from '../contracts/threads.js'
import { ChildProviderFallbackSchema, ChildRunFailureSchema } from '../contracts/subagent-retry.js'
import { MAX_TURN_ATTACHMENT_IDS } from '../contracts/attachments.js'
import {
  ComposerContextAttachmentSchema,
  MAX_COMPOSER_CONTEXT_ATTACHMENTS
} from '../contracts/composer-context.js'
import { UserFileReferenceSchema } from '../contracts/items.js'
import {
  ChildRunActivity,
  type ChildRunActivity as ChildRunActivityValue,
  type RuntimeEvent
} from '../contracts/events.js'
import type { EventBus } from '../ports/event-bus.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { TurnService } from '../services/turn-service.js'
import { loadWorkspaceAgentProfiles } from './workspace-agents.js'
import type { SubagentRoutingDocument } from './subagent-router.js'
import { BUILTIN_SUBAGENT_PROFILES } from './builtin-profiles.js'
import { BUILTIN_AGENT_CATALOG_BY_ID } from './builtin-agent-catalog.js'
import { resolveTurnClientSurface } from '../loop/turn-context-resolver.js'
import { AtomicJsonFile, isManagerAtomicJsonPath } from '../extensions/atomic-json.js'
import { withManagerDataMutex } from '../manager/data-mutex.js'
import {
  FastContextEvidencePackSchema,
  FastContextTaskSchema,
  type FastContextEvidencePack,
  type FastContextTask
} from './fast-context-evidence.js'
import { DetachedChildHandoffStore } from './detached-child-handoff-store.js'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'

const ChildRunUsage = z.object({
  promptTokens: z.number().int().nonnegative().default(0),
  completionTokens: z.number().int().nonnegative().default(0),
  totalTokens: z.number().int().nonnegative().default(0),
  cachedTokens: z.number().int().nonnegative().optional(),
  cacheHitTokens: z.number().int().nonnegative().optional(),
  cacheMissTokens: z.number().int().nonnegative().optional(),
  cacheHitRate: z.number().min(0).max(1).nullable().optional(),
  turns: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  costCny: z.number().nonnegative().optional(),
  cacheSavingsUsd: z.number().nonnegative().optional(),
  cacheSavingsCny: z.number().nonnegative().optional(),
  tokenEconomySavingsTokens: z.number().int().nonnegative().optional(),
  tokenEconomySavingsUsd: z.number().nonnegative().optional(),
  tokenEconomySavingsCny: z.number().nonnegative().optional()
})

const ChildReturnFormat = z.enum(['summary', 'evidence'])
export type ChildReturnFormat = z.infer<typeof ChildReturnFormat>

export const ChildResultRef = z.object({
  artifactId: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
  lineCount: z.number().int().nonnegative(),
  mimeType: z.literal('text/markdown')
}).strict()
export type ChildResultRef = z.infer<typeof ChildResultRef>

export const ChildRunLauncher = z.preprocess(
  (value) => (value === 'explore_agent' ? 'fast_context' : value),
  z.enum([
    'delegate_task',
    'fast_context',
    // Retired PPT sub-agent; kept so persisted child runs still load.
    'ppt_agent',
    'component_design',
    'diagram_design',
    'graph',
    'manager-worker'
  ])
)
export type ChildRunLauncher = z.infer<typeof ChildRunLauncher>

export const ChildRunTerminationReason = z.enum([
  'user_stop',
  'manual_stop',
  'runtime_restart',
  'child_error'
])
export type ChildRunTerminationReason = z.infer<typeof ChildRunTerminationReason>

export function isGenericChildLauncher(launcher: ChildRunLauncher | undefined): boolean {
  return launcher === 'delegate_task' || launcher === 'fast_context'
}

/** Fast Context results are evidence snapshots, not resumable work sessions. */
export function isResumableChildRun(input: Pick<ChildRunRecord, 'launcher' | 'fastContext'>): boolean {
  return input.fastContext !== true && isGenericChildLauncher(input.launcher)
}

/**
 * Exact user-authored turn source forwarded into a child. Host-owned control
 * instructions deliberately live outside this envelope so they cannot replace
 * or amend the child user message.
 */
export const ChildSourceEnvelope = z.object({
  prompt: z.string().min(1),
  displayText: z.string().optional(),
  attachmentIds: z.array(z.string().min(1)).max(MAX_TURN_ATTACHMENT_IDS).default([]),
  composerContexts: z.array(ComposerContextAttachmentSchema)
    .max(MAX_COMPOSER_CONTEXT_ATTACHMENTS)
    .default([]),
  fileReferences: z.array(UserFileReferenceSchema).default([]),
  agentSurface: z.enum(['code', 'write', 'design']).optional()
}).strict()
export type ChildSourceEnvelope = z.infer<typeof ChildSourceEnvelope>

export const ChildSecuritySnapshot = z.object({
  /** Immutable parent workspace boundary; also used as the child working directory. */
  sandboxRoot: z.string().min(1),
  allowedModelProviderIds: z.array(z.string().min(1)).optional(),
  allowedModelIds: z.array(z.string().min(1)).optional(),
  allowedProviderIds: z.array(z.string().min(1)).optional(),
  allowedToolNames: z.array(z.string().min(1)).optional(),
  allowedSkillIds: z.array(z.string().min(1)).optional(),
  allowedReadPaths: z.array(z.string().min(1)).optional(),
  allowHostReads: z.boolean().optional(),
  allowedWritePaths: z.array(z.string().min(1)).optional(),
  allowedArtifactIds: z.array(z.string().min(1)).optional(),
  blockedProviderIds: z.array(z.string().min(1)).optional(),
  blockedToolNames: z.array(z.string().min(1)).optional(),
  blockedSkillIds: z.array(z.string().min(1)).optional(),
  /** Whether workspace/global AGENTS instructions may enter this child. */
  instructionsEnabled: z.boolean().optional(),
  memoryEnabled: z.boolean().default(false)
}).strict()
export type ChildSecuritySnapshot = z.infer<typeof ChildSecuritySnapshot>

export const ChildRoutingMetadata = z.object({
  method: z.enum([
    'explicit-profile',
    'explicit-skill',
    'explicit-custom',
    'explicit-generated',
    'bm25-llm-profile',
    'bm25-llm-skill',
    'bm25-llm-custom',
    'bm25-llm-generated',
    'bm25-fallback-profile',
    'bm25-fallback-skill',
    'bm25-fallback-custom',
    'bm25-fallback-generated',
    /** ADE manager worker selection. */
    'worker-selector'
  ]),
  /** 'harness' marks a worker-selector pick with no bound profile. */
  selectedKind: z.enum(['profile', 'skill', 'custom', 'generated', 'harness']),
  selectedId: z.string().min(1),
  agentSurface: z.enum(['code', 'write', 'design']).optional(),
  reason: z.string().max(2_000).optional(),
  confidence: z.number().min(0).max(1).optional(),
  candidates: z.array(z.object({
    kind: z.enum(['profile', 'skill', 'harness']),
    targetId: z.string().min(1),
    name: z.string().min(1).max(256),
    description: z.string().max(2_000).optional(),
    toolPolicy: SubagentToolPolicy.optional(),
    source: z.enum(['builtin', 'configured', 'workspace', 'skill']),
    score: z.number().nonnegative()
  }).strict()).max(5).default([]),
  /** Snapshot of a one-shot custom role. It is never merged into persistent config. */
  customAgent: SubagentProfileConfig.optional(),
  generation: z.object({
    method: z.enum(['llm-exemplars', 'deterministic-fallback']),
    referenceAgentIds: z.array(z.string().min(1)).max(3),
    reason: z.string().max(2_000)
  }).strict().optional()
}).strict()
export type ChildRoutingMetadata = z.infer<typeof ChildRoutingMetadata>

export function profileAvailableOnSurface(
  profile: Pick<SubagentProfileConfig, 'surfaces'>,
  surface: 'code' | 'write' | 'design'
): boolean {
  const surfaces = profile.surfaces ?? ['shared']
  return surfaces.includes('shared') || surfaces.includes(surface)
}

export const ChildRunRecord = z.object({
  id: z.string().min(1),
  parentThreadId: z.string().min(1),
  parentTurnId: z.string().min(1),
  agentSurface: z.enum(['code', 'write', 'design']).optional(),
  /** Initiating client surface retained so resumed children keep the same tool plane. */
  clientSurface: z.enum(['gui', 'tui', 'cli', 'api', 'im', 'extension']).optional(),
  label: z.string().optional(),
  prompt: z.string().min(1),
  /** Exact active parent turn source, when a first-class host forwards it. */
  source: ChildSourceEnvelope.optional(),
  /** Legacy read compatibility. New child runs keep host control only in private session context. */
  controlPrompt: z.string().min(1).optional(),
  workspace: z.string().optional(),
  model: z.string().optional(),
  /** Resolved provider id the child routed through, when one was selected. */
  providerId: z.string().optional(),
  /** Opaque account id inherited only with the same selected provider route. */
  accountId: z.string().optional(),
  /** Exact acting parent route captured at admission, never a mutable global default. */
  parentModelRoute: z.object({
    model: z.string().min(1),
    providerId: z.string().min(1),
    accountId: z.string().optional(),
    reasoningEffort: ModelReasoningEffort.optional(),
    serviceTier: z.literal('priority').optional()
  }).strict().optional(),
  /** Retained across resume/restart so automatic fallback cannot loop. */
  providerFallback: ChildProviderFallbackSchema.optional(),
  /** Effective reasoning strength used by the child model request. */
  reasoningEffort: ModelReasoningEffort.optional(),
  /** Effective Codex service tier used by the child model request ('fast' = priority). */
  serviceTier: z.literal('priority').optional(),
  /** Resolved subagent profile name, when one was selected. */
  profile: z.string().optional(),
  /** Legacy read compatibility; new child runs never write skillId. */
  skillId: z.string().optional(),
  /** Retrieval/judge decision captured for diagnostics and reproducibility. */
  routing: ChildRoutingMetadata.optional(),
  /** Exact role definition executed by this child, including fixed/workspace profiles. */
  profileSnapshot: SubagentProfileConfig.optional(),
  profileSource: z.enum(['builtin', 'configured', 'workspace', 'custom', 'generated']).optional(),
  profileFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  /** Immutable parent capability boundary captured before the child is queued. */
  security: ChildSecuritySnapshot.optional(),
  /** Effective tool policy applied to the child (read-only vs inherited). */
  toolPolicy: SubagentToolPolicy.optional(),
  /** Parent policy captured when the child was created. */
  approvalPolicy: ApprovalPolicySchema.optional(),
  sandboxMode: SandboxModeSchema.optional(),
  approvalReviewer: ApprovalReviewerSchema.default(DEFAULT_APPROVAL_REVIEWER),
  /** True when this child is detached from the parent turn lifecycle. */
  detached: z.boolean().optional(),
  /** First-class caller that owns recovery policy for this child. */
  launcher: ChildRunLauncher.optional(),
  /** Budgeted source-only retrieval child; never runs a provider-native SDK loop. */
  fastContext: z.literal(true).optional(),
  /** Original grouped retrieval requests, retained for evidence and resume projection. */
  fastContextTasks: z.array(FastContextTaskSchema).min(1).max(4).optional(),
  /** Workspace-relative paths the parent marked as likely relevant. */
  fastContextHintPaths: z.array(z.string().min(1).max(1_024)).max(16).optional(),
  /** Legacy persisted field of the retired PPT sub-agent; never written. */
  pptWorkflow: z.unknown().optional(),
  status: z.enum(['queued', 'running', 'completed', 'failed', 'aborted']),
  /** Why the latest attempt ended; cleared when another attempt starts. */
  terminationReason: ChildRunTerminationReason.optional(),
  /** Durable eligibility for the generic delegate_task resume path. */
  resumable: z.boolean().optional(),
  /** Safe structured classification for the latest failed attempt. */
  failure: ChildRunFailureSchema.optional(),
  summary: z.string().optional(),
  /** True when summary is only a bounded preview of the child result. */
  summaryTruncated: z.boolean().optional(),
  /** Full oversized Markdown result stored outside the parent model context. */
  resultRef: ChildResultRef.optional(),
  /** Safe reason the full result could not be externalized. */
  resultUnavailableReason: z.string().min(1).max(500).optional(),
  /** Legacy persisted fields of the retired PPT sub-agent; never written. */
  reviewBundle: z.unknown().optional(),
  reviewBundleParentTurnId: z.string().min(1).optional(),
  directionBundle: z.unknown().optional(),
  directionBundleParentTurnId: z.string().min(1).optional(),
  deckArtifact: z.unknown().optional(),
  deckArtifactParentTurnId: z.string().min(1).optional(),
  evidence: z.array(z.string().min(1).max(2_000)).max(32).optional(),
  /** Compact structured evidence returned to the parent instead of raw child history. */
  evidencePack: FastContextEvidencePackSchema.optional(),
  tokenBudget: z.number().int().positive().optional(),
  /** Legacy persisted field. New child runs do not use wall-clock budgets. */
  timeBudgetMs: z.number().int().positive().optional(),
  returnFormat: ChildReturnFormat.default('summary'),
  budgetExceeded: z.enum(['token', 'time']).optional(),
  error: z.string().optional(),
  usage: ChildRunUsage.default({ promptTokens: 0, completionTokens: 0, totalTokens: 0 }),
  /** True when the child reused the main agent's cached stable prefix. */
  prefixReused: z.boolean().optional(),
  /** Parent history items seeded into the child (0 = prefix-only). */
  inheritedHistoryItems: z.number().int().nonnegative().optional(),
  /** Tool calls the child executed during its run. */
  toolInvocations: z.number().int().nonnegative().optional(),
  /** Latest safe activity label mirrored from the child thread. */
  activity: ChildRunActivity.optional(),
  /** Wall-clock spent running (after leaving the queue). */
  durationMs: z.number().int().nonnegative().optional(),
  /** Wall-clock spent waiting for a parallel slot before starting. */
  queuedMs: z.number().int().nonnegative().optional(),
  /** Stable display order for this child inside its parent turn. */
  childSeq: z.number().int().nonnegative().optional(),
  /** Number of follow-up turns appended to this same persistent child session. */
  resumeCount: z.number().int().nonnegative().optional(),
  /** Number of model-initiated retries; manual user continuations do not increment it. */
  proactiveRetryCount: z.number().int().nonnegative().optional(),
  lastProactiveRetryAt: z.string().optional(),
  lastResumeAt: z.string().optional(),
  createdAt: z.string(),
  /** When the child left the queue and began running. */
  startedAt: z.string().optional(),
  updatedAt: z.string()
}).strict()
export type ChildRunRecord = z.infer<typeof ChildRunRecord>

export type ChildRunLifecycleMetadata = {
  model?: string
  providerId?: string
  accountId?: string
  reasoningEffort?: string
  profile?: string
  profileName?: string
}

export type ChildRunExecutor = (input: {
  /** Continue the persisted child thread instead of creating it again. */
  resumeChild?: boolean
  /** Host-owned provider fallback may reuse evidence from earlier turns. */
  providerFallbackContinuation?: boolean
  childId: string
  parentThreadId: string
  parentTurnId: string
  label?: string
  /** Resolved subagent profile id (e.g. `general`, `explore`); used for the child thread title. */
  profile?: string
  prompt: string
  /** Exact active parent turn source; never synthesized by the parent model. */
  source?: ChildSourceEnvelope
  /**
   * Host-owned idempotency key forwarded verbatim into `startTurn`. A retry
   * with the same key reattaches to the already-admitted child turn instead
   * of starting a second one.
   */
  clientRequestId?: string
  /** Host-pinned harness for the created thread / first turn (ADE worker route). */
  harnessId?: HarnessId
  /** Host-pinned credential mode for this turn (e.g. `kun-gateway`). */
  gatewayBinding?: HarnessGatewayBinding
    credentialMode?: HarnessCredentialMode
  /** Host-only execution-unit metadata persisted on first thread creation. */
  executionUnit?: ThreadExecutionUnit
  /** Trusted host control emitted as private chronological model context. */
  controlPrompt?: string
  workspace?: string
  model?: string
  providerId?: string
  accountId?: string
  clientSurface?: TurnClientSurface
  /** Product surface inherited from the active parent turn. */
  agentSurface?: 'code' | 'write' | 'design'
  systemPrompt?: string
  /** When true with a non-empty systemPrompt, skip prepending the Kun base prefix. */
  omitBasePrompt?: boolean
  allowedTools?: string[]
  /** Parent tool/provider/memory boundary; profile permissions may only narrow it. */
  security?: ChildSecuritySnapshot
  /** Built-in tool names blocked for this child (deny-list layered on inherit). */
  blockedTools?: string[]
  /** MCP server ids blocked for this child (deny-list; whole server toolset hidden). */
  blockedMcpServers?: string[]
  /** Skill ids blocked for this child (deny-list; catalog + activation + load_skill). */
  blockedSkills?: string[]
  /** Disable skill discovery and load_skill for standalone profile agents. */
  skillsEnabled?: boolean
  toolPolicy: SubagentToolPolicy
  /** Parent security snapshot; it takes precedence over executor defaults. */
  approvalPolicy?: ApprovalPolicy
  sandboxMode?: SandboxMode
  approvalReviewer?: ApprovalReviewer
  promptPreamble?: string
  /** True when the parent turn is a GUI design-canvas turn. */
  guiDesignCanvas?: boolean
  /** True when the parent turn is a GUI Excalidraw canvas turn. */
  guiExcalidrawCanvas?: boolean
  /** Reasoning depth for this profile's child model requests (default 'off'). */
  reasoningEffort?: string
  /** Effective Codex service tier for this child's model requests ('fast' = priority). */
  serviceTier?: 'priority'
  returnFormat?: ChildReturnFormat
  /** Strict budgeted retrieval mode used only by fast_context. */
  fastContext?: boolean
  /** Original task grouping used to build the structured evidence pack. */
  fastContextTasks?: readonly FastContextTask[]
  /** Workspace-relative paths searched first by Fast Context grep. */
  fastContextHintPaths?: readonly string[]
  signal: AbortSignal
}) => Promise<{
  summary: string
  summaryTruncated?: boolean
  resultRef?: ChildResultRef
  resultUnavailableReason?: string
  usage?: ChildRunRecord['usage']
  toolInvocations?: number
  prefixReused?: boolean
  inheritedHistoryItems?: number
  evidence?: string[]
  evidencePack?: FastContextEvidencePack
}>

export type ChildRunAggregate = {
  key: string
  label?: string
  model?: string
  runs: number
  completed: number
  failed: number
  aborted: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  costUsd?: number
  costCny?: number
  averageTotalTokens: number
  averageCostUsd?: number
  averageCostCny?: number
}

export class FileDelegationStore {
  readonly handoffs: DetachedChildHandoffStore
  private readonly cache = new Map<string, { mtimeMs: number; size: number; record: ChildRunRecord }>()
  private rootReady?: Promise<void>

  constructor(private readonly rootDir: string) {
    this.handoffs = new DetachedChildHandoffStore(rootDir)
  }

  async upsert(record: ChildRunRecord): Promise<void> {
    await this.ensureRoot()
    const path = join(this.rootDir, `${record.id}.json`)
    await withManagerDataMutex(`delegation-run:${record.id}`, async () => {
      if (isManagerAtomicJsonPath(path)) {
        await new AtomicJsonFile(path, (value) => ChildRunRecord.parse(value)).write(record)
      } else {
        await atomicWriteFile(path, JSON.stringify(record, null, 2), {
          allowDirectWriteFallback: false
        })
      }
      const info = await stat(path).catch(() => null)
      if (info) this.cache.set(`${record.id}.json`, { mtimeMs: info.mtimeMs, size: info.size, record })
      else this.cache.delete(`${record.id}.json`)
    })
  }

  async get(childId: string): Promise<ChildRunRecord | undefined> {
    await this.ensureRoot()
    const entryName = `${childId}.json`
    const path = join(this.rootDir, entryName)
    try {
      const info = await stat(path)
      const cached = this.cache.get(entryName)
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.record
      const parsed = ChildRunRecord.parse(JSON.parse(await readFile(path, 'utf8')))
      this.cache.set(entryName, { mtimeMs: info.mtimeMs, size: info.size, record: parsed })
      return parsed
    } catch (error) {
      if (isNotFound(error)) {
        this.cache.delete(entryName)
        return undefined
      }
      throw error
    }
  }

  async delete(childId: string): Promise<void> {
    const entryName = `${childId}.json`
    const path = join(this.rootDir, entryName)
    if (!this.cache.has(entryName)) {
      const exists = await stat(path).then(() => true, (error) => {
        if (isNotFound(error)) return false
        throw error
      })
      if (!exists) return
    }
    await this.ensureRoot()
    await withManagerDataMutex(`delegation-run:${childId}`, async () => {
      this.cache.delete(entryName)
      await rm(path, { force: true })
    })
  }

  async list(parentThreadId?: string): Promise<ChildRunRecord[]> {
    let rawEntries: string[]
    try {
      rawEntries = await readdir(this.rootDir)
    } catch (error) {
      if (isNotFound(error)) {
        this.cache.clear()
        return []
      }
      throw error
    }
    const entries = rawEntries
      .filter((entry) => entry.endsWith('.json') && entry !== 'detached-child-handoffs.json')
    const present = new Set(entries)
    for (const key of this.cache.keys()) {
      if (!present.has(key)) this.cache.delete(key)
    }
    // A child run's parentThreadId is immutable after creation, so cached entries
    // belonging to a different parent need no stat() on filtered listings.
    const candidates = parentThreadId
      ? entries.filter((entry) => {
          const cached = this.cache.get(entry)
          return !cached || cached.record.parentThreadId === parentThreadId
        })
      : entries
    const records: ChildRunRecord[] = []
    const concurrency = 16
    for (let offset = 0; offset < candidates.length; offset += concurrency) {
      const slice = candidates.slice(offset, offset + concurrency)
      const batch = await Promise.all(slice.map(async (entry) => {
        const path = join(this.rootDir, entry)
        try {
          const info = await stat(path)
          const cached = this.cache.get(entry)
          if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
            return cached.record
          }
          const parsed = ChildRunRecord.parse(JSON.parse(await readFile(path, 'utf8')))
          this.cache.set(entry, { mtimeMs: info.mtimeMs, size: info.size, record: parsed })
          return parsed
        } catch {
          this.cache.delete(entry)
          return null
        }
      }))
      for (const record of batch) {
        if (record && (!parentThreadId || record.parentThreadId === parentThreadId)) {
          records.push(record)
        }
      }
    }
    return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  private async ensureRoot(): Promise<void> {
    if (!this.rootReady) {
      this.rootReady = mkdir(this.rootDir, { recursive: true, mode: 0o700 })
        .then(() => applyPosixMode(this.rootDir, 0o700))
        .catch((error) => {
          this.rootReady = undefined
          throw error
        })
    }
    await this.rootReady
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
}
