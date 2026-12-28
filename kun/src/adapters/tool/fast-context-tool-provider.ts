import type { DelegationRuntime } from '../../delegation/delegation-runtime.js'
import {
  buildFastContextEvidencePack,
  type FastContextEvidencePack,
  type FastContextTask
} from '../../delegation/fast-context-evidence.js'
import {
  ModelReasoningEffort,
  type SubagentProfileConfig
} from '../../contracts/capabilities.js'
import type { ToolExecutionUpdate, ToolHostContext } from '../../ports/tool-host.js'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import {
  FAST_CONTEXT_MAX_HINT_PATHS,
  parseFastContextHintPaths,
  prepareFastContextRun,
  type FastContextRunPreparation
} from './fast-context-run-preparation.js'
import { elapsedMs } from '../../delegation/delegation-runtime-support.js'
import {
  resolveFastContextExecutionRoute,
  type FastContextModelRouteSupport
} from './fast-context-model-route.js'

export {
  createFastContextModelRouteSupport,
  FAST_CONTEXT_DIRECT_MODEL_REQUIRED_ERROR,
  type FastContextDirectModelRoute,
  type FastContextModelRouteSupport
} from './fast-context-model-route.js'

export const FAST_CONTEXT_TOOL_NAME = 'fast_context' as const
export const FAST_CONTEXT_PROVIDER_ID = 'fast-context' as const
export const FAST_CONTEXT_QUEUE_TIMEOUT_MS = 30_000

export type FastContextToolConfig = {
  enabled?: boolean
  model?: string
  providerId?: string
  reasoningEffort?: ModelReasoningEffort
  fast?: boolean
}

/** Fast Context's managed source-tool boundary. */
export const FAST_CONTEXT_ALLOWED_TOOLS = ['grep', 'glob', 'read'] as const

const FAST_CONTEXT_LABEL = 'Fast Context retrieval'
const FAST_CONTEXT_SYSTEM_PROMPT = [
  'You are Kun’s budgeted repository retrieval agent.',
  'You may only use grep, glob, and read. Do not use shell, web, repo maps, skills, mutation, or delegation.',
  'Emit no more than four source tool calls in one model round; continue a larger investigation in the next retrieval round.',
  'Keep source inspection narrow and return concise task conclusions with file-and-line evidence.'
].join(' ')
const FAST_CONTEXT_STOP_RULE = 'Finish as soon as the evidence is sufficient. Continue only for new locations or missing tasks. Do not repeat equivalent calls. When tools are disabled, return task conclusions without calling tools.'
const FAST_CONTEXT_PROMPT_PREAMBLE = [
  'You are Kun’s budgeted repository retrieval agent.',
  'Use only grep, glob, and read. Locate candidates, target those paths, and read small relevant ranges.',
  'Emit no more than four source tool calls in one model round. Continue remaining independent lookups in the next retrieval round.',
  FAST_CONTEXT_STOP_RULE,
  'Do not use shell, web, repo maps, skills, or any mutation. Do not dump raw tool output.',
  'Finish with concise sections headed “Task 1:”, “Task 2:”, and so on. State uncertainty when source evidence is incomplete.'
].join(' ')

const FAST_CONTEXT_DESCRIPTION = [
  'Run a Fast Context repository retrieval before broad code exploration. Submit 1-4 scoped tasks together; one budgeted child investigates them as a single retrieval run.',
  'The child uses only grep, glob, and read, adapts retrieval rounds to evidence gained, executes at most four source calls concurrently, and returns compact file-and-line evidence. If evidencePack.partialReason is set, verify the partial results and any gaps.',
  'Use a later fast_context call for questions that depend on this evidence. 即使后续需要修改文件，也必须先调用 fast_context；复杂问题请在一个批次中提交 2-4 个互不重叠的任务。',
  'Pass hintPaths with files or directories you already know are relevant (mentioned by the user, open or selected, recently edited, or cited by earlier evidence); the child searches them first instead of the whole workspace.'
].join(' ')

/**
 * First-class budgeted repository retriever. `tasks` remains a 1-4 item API,
 * but all tasks share one child and one global source-tool budget.
 */
export function buildFastContextToolProvider(
  runtime: DelegationRuntime | undefined,
  config: () => FastContextToolConfig | undefined,
  routeSupport?: FastContextModelRouteSupport
): CapabilityToolProvider[] {
  if (!runtime?.enabled()) return []
  const shouldAdvertise = (context: ToolHostContext): boolean => {
    const cfg = config()
    if (cfg?.enabled === false) return false
    if (!routeSupport) return true
    return resolveFastContextExecutionRoute(cfg, context, routeSupport).available
  }
  return [{
    id: FAST_CONTEXT_PROVIDER_ID,
    kind: 'delegation',
    enabled: true,
    available: true,
    effects: {
      network: false,
      externalWrite: false,
      processExecution: false,
      guiAutomation: false
    },
    tools: [LocalToolHost.defineTool({
      name: FAST_CONTEXT_TOOL_NAME,
      description: FAST_CONTEXT_DESCRIPTION,
      inputSchema: {
        type: 'object',
        properties: {
          tasks: {
            type: 'array', minItems: 1, maxItems: 4,
            description: 'One Fast Context wave of 1-4 scoped retrieval tasks. Dependent questions belong in a later wave.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', minLength: 1, description: 'Short task title.' },
                query: { type: 'string', minLength: 1, description: 'Scoped repository question and expected evidence.' }
              },
              required: ['title', 'query'], additionalProperties: false
            }
          },
          hintPaths: {
            type: 'array', maxItems: FAST_CONTEXT_MAX_HINT_PATHS,
            items: { type: 'string', minLength: 1 },
            description: 'Optional workspace-relative files or directories already known to be relevant; searched first.'
          }
        },
        required: ['tasks'], additionalProperties: false
      },
      policy: 'auto',
      sideEffect: 'read-only',
      shouldAdvertise,
      execute: async (args, context, onUpdate) => {
        const cfg = config()
        if (cfg?.enabled === false) return { output: { error: 'fast_context is disabled in Lab settings' }, isError: true }
        const resolvedRoute = resolveFastContextExecutionRoute(cfg, context, routeSupport)
        if (!resolvedRoute.available) {
          return { output: { error: resolvedRoute.reason }, isError: true }
        }
        const parsed = parseExploreTasks(args.tasks)
        if ('error' in parsed) return { output: { error: parsed.error }, isError: true }
        // The model never chooses a sandbox root. It may only retrieve inside
        // the immutable workspace captured by the parent tool context.
        const workspace = context.workspace
        const state = new FastContextRunState(parsed.tasks, onUpdate)
        const preparation: FastContextRunPreparation = await prepareFastContextRun({
          context,
          hintPaths: parseFastContextHintPaths(args.hintPaths)
        }).catch(() => ({ hintPaths: [] }))
        const inheritParentDefaults =
          resolvedRoute.mode === 'inherit' ||
          (resolvedRoute.mode === 'explicit' && resolvedRoute.inheritParent)
        const routeFields =
          resolvedRoute.mode === 'fallback'
            ? {
                inheritedModel: resolvedRoute.route.model,
                ...(resolvedRoute.route.providerId ? { inheritedProviderId: resolvedRoute.route.providerId } : {}),
                ...(resolvedRoute.route.accountId ? { inheritedAccountId: resolvedRoute.route.accountId } : {})
              }
            : inheritParentDefaults
              ? inheritedModelRoute(context)
              : {}
        try {
          const record = await runtime.runChild({
            parentThreadId: context.threadId,
            parentTurnId: context.turnId,
            launcher: 'fast_context',
            label: FAST_CONTEXT_LABEL,
            prompt: fastContextPrompt(parsed.tasks, preparation),
            workspace,
            inlineProfile: buildFastContextInlineProfile(cfg ?? {}),
            agentSurface: context.agentSurface ?? 'code',
            inheritSessionDefaults: inheritParentDefaults,
            ...(cfg?.fast === true ? { serviceTier: 'priority' as const } : {}),
            ...(inheritParentDefaults && context.serviceTier === 'priority' ? { inheritedServiceTier: 'priority' as const } : {}),
            ...routeFields,
            ...(inheritParentDefaults && context.reasoningEffort?.trim()
              ? { inheritedReasoningEffort: context.reasoningEffort.trim() }
              : {}),
            security: securitySnapshot(workspace, context),
            approvalPolicy: context.approvalPolicy,
            ...(context.sandboxMode ? { sandboxMode: context.sandboxMode } : {}),
            approvalReviewer: context.approvalReviewer ?? 'user',
            ...(context.clientSurface ? { clientSurface: context.clientSurface } : {}),
            returnFormat: 'summary',
            fastContext: true,
            fastContextTasks: parsed.tasks,
            ...(preparation.hintPaths.length ? { fastContextHintPaths: preparation.hintPaths } : {}),
            queueTimeoutMs: FAST_CONTEXT_QUEUE_TIMEOUT_MS,
            onQueued: async (childId, _profile, metadata) => state.update({
              childId, status: 'queued', model: resolveExploreModel(metadata?.model, context),
              profileName: metadata?.profileName?.trim() || 'Repository Explorer'
            }),
            onRunning: async (childId, _profile, metadata) => state.update({
              childId, status: 'running', model: resolveExploreModel(metadata?.model, context),
              profileName: metadata?.profileName?.trim() || 'Repository Explorer'
            }),
            signal: context.abortSignal
          })
          await state.finish(record, context)
        } catch (error) {
          await state.fail(context.abortSignal.aborted ? 'aborted' : 'failed', errorMessage(error))
        }
        const output = state.output()
        return { output, isError: output.status === 'failed' || output.status === 'aborted' }
      }
    })]
  }]
}

type ExploreStatus = 'queued' | 'running' | 'completed' | 'failed' | 'aborted'

type FastContextOutput = {
  status: ExploreStatus
  childId?: string
  label: string
  title: string
  launcher: 'fast_context'
  profile: 'explore'
  profileName: string
  model?: string
  error?: string
  failure?: { source: 'model' | 'runtime' | 'contract'; code?: string; category?: string }
  providerFallback?: Awaited<ReturnType<DelegationRuntime['runChild']>>['providerFallback']
  queuedMs?: number
  toolInvocations?: number
  attemptStartedAt?: string
  attemptDurationMs?: number
  durationMs?: number
  parentThreadId?: string
  parentTurnId?: string
  terminationReason?: 'user_stop' | 'manual_stop' | 'runtime_restart' | 'child_error'
  resumable?: boolean
  resumeCount?: number
  evidencePack: FastContextEvidencePack
  child: {
    childId?: string
    status: ExploreStatus
    profile: 'explore'
    profileName: string
    model?: string
    parentThreadId?: string
    parentTurnId?: string
    launcher: 'fast_context'
    attemptStartedAt?: string
    attemptDurationMs?: number
  }
}

class FastContextRunState {
  private status: ExploreStatus = 'queued'
  private childId: string | undefined
  private model: string | undefined
  private profileName = 'Repository Explorer'
  private record: Awaited<ReturnType<DelegationRuntime['runChild']>> | undefined
  private error: string | undefined
  private pack: FastContextEvidencePack
  private emission = Promise.resolve()

  constructor(
    private readonly tasks: FastContextTask[],
    private readonly onUpdate: ((update: ToolExecutionUpdate) => Promise<void> | void) | undefined
  ) {
    this.pack = emptyEvidencePack(tasks)
  }

  output(): FastContextOutput {
    const record = this.record
    const child = compact({
      childId: this.childId,
      status: this.status,
      profile: 'explore' as const,
      profileName: this.profileName,
      model: this.model,
      parentThreadId: record?.parentThreadId,
      parentTurnId: record?.parentTurnId,
      launcher: 'fast_context' as const,
      attemptStartedAt: record?.startedAt,
      attemptDurationMs: record?.startedAt
        ? elapsedMs(record.startedAt, record.updatedAt)
        : undefined
    })
    return compact({
      status: this.status,
      childId: this.childId,
      label: FAST_CONTEXT_LABEL,
      title: FAST_CONTEXT_LABEL,
      launcher: 'fast_context' as const,
      profile: 'explore' as const,
      profileName: this.profileName,
      model: this.model,
      error: this.error,
      failure: record?.failure,
      providerFallback: record?.providerFallback,
      queuedMs: record?.queuedMs,
      toolInvocations: record?.toolInvocations,
      attemptStartedAt: record?.startedAt,
      attemptDurationMs: record?.startedAt
        ? elapsedMs(record.startedAt, record.updatedAt)
        : undefined,
      durationMs: record?.durationMs,
      parentThreadId: record?.parentThreadId,
      parentTurnId: record?.parentTurnId,
      terminationReason: record?.terminationReason,
      resumable: record?.resumable,
      resumeCount: record?.resumeCount,
      evidencePack: this.pack,
      child
    })
  }

  async emit(): Promise<void> {
    if (!this.onUpdate) return
    const snapshot = this.output()
    this.emission = this.emission.then(async () => this.onUpdate?.({ output: snapshot, isError: false }))
    await this.emission
  }

  async update(patch: { childId?: string; status?: ExploreStatus; model?: string; profileName?: string }): Promise<void> {
    if (patch.childId) this.childId = patch.childId
    if (patch.status && statusRank(patch.status) >= statusRank(this.status)) this.status = patch.status
    if (patch.model) this.model = patch.model
    if (patch.profileName) this.profileName = patch.profileName
    await this.emit()
  }

  async finish(record: Awaited<ReturnType<DelegationRuntime['runChild']>>, context: ToolHostContext): Promise<void> {
    this.record = record
    this.childId = record.id
    this.status = record.status
    this.model = resolveExploreModel(record.model, context)
    this.profileName = record.profileSnapshot?.name?.trim() || this.profileName
    this.error = record.status === 'failed' || record.status === 'aborted' ? record.error ?? record.status : undefined
    this.pack = record.evidencePack ?? buildFastContextEvidencePack({
      tasks: this.tasks,
      items: [],
      turnId: '',
      summary: record.summary,
      ...(this.error ? { failure: this.error } : {})
    })
    await this.emit()
  }

  async fail(status: 'failed' | 'aborted', error: string): Promise<void> {
    this.status = status
    this.error = error
    this.pack = buildFastContextEvidencePack({ tasks: this.tasks, items: [], turnId: '', failure: error })
    await this.emit()
  }
}

function buildFastContextInlineProfile(cfg: FastContextToolConfig): { id: string; profile: SubagentProfileConfig; source: 'builtin' } {
  const model = cfg.model?.trim()
  const providerId = cfg.providerId?.trim()
  const reasoningEffort = ModelReasoningEffort.safeParse(cfg.reasoningEffort).success ? cfg.reasoningEffort : undefined
  return {
    id: 'explore', source: 'builtin',
    profile: {
      mode: 'subagent', toolPolicy: 'readOnly', skillsEnabled: false,
      allowedTools: [...FAST_CONTEXT_ALLOWED_TOOLS],
      blockedTools: ['delegate_task', 'generate_subagent', 'load_skill'],
      systemPrompt: FAST_CONTEXT_SYSTEM_PROMPT,
      promptPreamble: FAST_CONTEXT_PROMPT_PREAMBLE,
      ...(model && providerId ? { model, providerId } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {})
    }
  }
}

function fastContextPrompt(tasks: readonly FastContextTask[], preparation: FastContextRunPreparation): string {
  return [
    'Investigate this batch as one Fast Context retrieval run.',
    'Locate candidate files, grep candidate paths, then read necessary local ranges.',
    'Emit no more than four grep, glob, or read calls in one model round. Continue any remaining lookup in the next retrieval round.',
    FAST_CONTEXT_STOP_RULE,
    `Every grep, glob, and read call must include a non-empty task_indexes array of 1-based task numbers (1-${tasks.length}); include every task supported by shared evidence.`,
    'Use the minimum source calls needed. Do not request broad recursive scans after candidates are known.',
    'Give grep a path or a glob whenever the overview, the priority scope, or an earlier result suggests one. Results are ranked by relevance, so the first matches are the most likely files.',
    'Your final response must contain one concise `Task N:` conclusion for every task, with uncertainty where evidence is missing.',
    ...(preparation.hintPaths.length
      ? [`Priority scope (paths the parent marked as relevant; grep without a path searches these first):\n${preparation.hintPaths.map((path) => `- ${path}`).join('\n')}`]
      : []),
    ...(preparation.skeleton ? [preparation.skeleton] : []),
    ...tasks.map((task, index) => `Task ${index + 1}: ${task.title}\n${task.query}`)
  ].join('\n\n')
}

function securitySnapshot(workspace: string, context: ToolHostContext) {
  const hostReads = context.allowHostReads === true && !context.allowedReadPaths
  return {
    sandboxRoot: workspace,
    // The retrieval child is an opaque implementation of the already-authorized
    // fast_context call. It receives no caller tool/provider catalog: its own
    // profile and ToolHost wrapper enforce exactly grep, glob, and read.
    allowedModelProviderIds: context.allowedModelProviderIds
      ? [...context.allowedModelProviderIds]
      : undefined,
    allowedModelIds: context.allowedModelIds ? [...context.allowedModelIds] : undefined,
    ...(context.allowedReadPaths
      ? { allowedReadPaths: [...context.allowedReadPaths] }
      : hostReads
        ? { allowHostReads: true }
        : { allowedReadPaths: ['.'] }),
    memoryEnabled: false
  }
}

function inheritedModelRoute(context: ToolHostContext) {
  return {
    ...(context.actingModelRoute?.model ? { inheritedModel: context.actingModelRoute.model } : context.model?.id?.trim() ? { inheritedModel: context.model.id.trim() } : {}),
    ...(context.actingModelRoute?.providerId ? { inheritedProviderId: context.actingModelRoute.providerId } : context.modelProviderId?.trim() ? { inheritedProviderId: context.modelProviderId.trim() } : {}),
    ...(context.actingModelRoute?.accountId ? { inheritedAccountId: context.actingModelRoute.accountId } : {})
  }
}

function emptyEvidencePack(tasks: readonly FastContextTask[]): FastContextEvidencePack {
  return buildFastContextEvidencePack({ tasks, items: [], turnId: '' })
}

function parseExploreTasks(value: unknown): { tasks: FastContextTask[] } | { error: string } {
  if (!Array.isArray(value)) return { error: 'tasks must be an array with 1-4 items' }
  if (value.length < 1) return { error: 'tasks must contain at least 1 item' }
  if (value.length > 4) return { error: 'tasks must contain at most 4 items' }
  const tasks: FastContextTask[] = []
  for (const [index, candidate] of value.entries()) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return { error: `tasks[${index}] must be an object` }
    const task = candidate as Record<string, unknown>
    const title = stringValue(task.title)
    const query = stringValue(task.query)
    if (!title) return { error: `tasks[${index}].title is required` }
    if (!query) return { error: `tasks[${index}].query is required` }
    tasks.push({ title: title.slice(0, 240), query: query.slice(0, 4_000) })
  }
  return { tasks }
}

function statusRank(status: ExploreStatus): number {
  return status === 'queued' ? 0 : status === 'running' ? 1 : 2
}

function resolveExploreModel(model: string | undefined, context: ToolHostContext): string | undefined {
  return model?.trim() || context.actingModelRoute?.model?.trim() || context.model?.id?.trim() || undefined
}

function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 500)
}
