import { extractTaskPacket, reviewedSummary } from '../../../../../kun/src/handoff/task-packet'
import { packetReview, reviewText } from './handoff-review'
import { executionIdentityKey, requiresIsolatedSession } from '../../../../../kun/src/contracts/execution-identity'
import { credentialGroupFromKey } from '../../lib/ade-composer-harness'
import type { ChatState } from '../../store/chat-store-types'
import { composerDraftFor, threadHasComposerDraft } from '../../store/composer-drafts'
import type { ComposerSource } from './composer-source-types'

export function sourceRoute(source: ComposerSource) {
  const { harnessId, groupId, quota } = source
  const profile = harnessId === 'kun' ? null : credentialGroupFromKey(groupId)
  const accountId = quota.kind === 'provider' ? quota.accountId : quota.kind === 'subscription' ? quota.request.accountId : undefined
  return { harnessId, accountId: accountId ?? '', providerId: harnessId === 'kun' ? groupId : profile?.providerId || 'default',
    credentialMode: profile?.mode, gatewayBinding: profile?.gatewayBinding }
}

export function isolateSource(current: ComposerSource | undefined, next: ComposerSource) {
  return requiresIsolatedSession(current && sourceRoute(current), sourceRoute(next)) ||
    (next.harnessId !== 'kun' && (current?.id !== next.id || current.presetId !== next.presetId))
}

/** Re-resolve the grant, not just its display label or its position in the catalog. */
export function sourceRevision(source: ComposerSource) {
  return JSON.stringify([source.id, source.groupId, source.presetId, source.billing, source.label, source.agentLabel,
    executionIdentityKey(sourceRoute(source))])
}

export { reviewedSummary }

export function taskSummary(state: ChatState, zh: boolean): string {
  const thread = state.threads.find((item) => item.id === state.activeThreadId)
  if (!thread || state.threadLoadingId) return ''
  // Auto/legacy titles can be literal first-message excerpts. Only use explicitly renamed titles.
  const goal = state.activeThreadGoal?.threadId === thread.id ? state.activeThreadGoal.objective : undefined
  const packet = extractTaskPacket({
    workspace: thread.workspace,
    goal: goal || (thread.titleAuto === false ? thread.title : undefined),
    tasks: state.activeThreadTodos?.threadId === thread.id ? state.activeThreadTodos.items : [],
    sandbox: state.composerExecutionSettings?.sandboxMode ?? thread.sandboxMode,
    blocks: state.blocks ?? []
  })
  return reviewText(packetReview(packet, zh), zh)
}

export function routeSnapshot(state: ChatState) {
  return JSON.stringify([state.route, state.activeThreadId, state.workspaceRoot, state.adeDraftRevision,
    state.composerHarnessId, state.composerCredentialMode, state.composerProviderId, state.composerAgentId,
    state.composerModel, state.composerGatewayBinding])
}

export function idleChat(state: ChatState) {
  return state.route === 'chat' && state.runtimeConnection === 'ready' && !state.busy && !state.currentTurnId &&
    !state.threadLoadingId && !state.queuedMessages.length
}

export function handoffWorkspace(state: ChatState) {
  const thread = state.threads.find((t) => t.id === state.activeThreadId)
  if (!thread || thread.archived || thread.executionUnit || thread.taskWorkspaceId || thread.additionalWorkspaces?.length ||
    thread.workspaceMode === 'ade' || (thread.agentSurface && thread.agentSurface !== 'code') ||
    thread.agentId || state.composerAgentId || (thread.relation && thread.relation !== 'primary')) return undefined
  return thread.workspace
}

// Version the intent, not just its final route (A → B → A is not the same approval).
let revision = 0
const versions = new WeakMap<() => ChatState, number>()
export function beginSourceSwitch(get: () => ChatState) {
  const id = ++revision
  versions.set(get, id)
  return { id, current: () => versions.get(get) === id }
}

/** Only an empty, newly allocated thread can receive a cross-identity transfer. */
export async function openIsolatedChat(get: () => ChatState, target: ComposerSource, model: string,
  intent: ReturnType<typeof beginSourceSwitch>, canActivate: () => boolean) {
  const workspace = handoffWorkspace(get())
  const origin = get().activeThreadId
  const route = sourceRoute(target)
  const guard = () => intent.current() && canActivate() && idleChat(get()) && get().activeThreadId === origin &&
    handoffWorkspace(get()) === workspace
  if (!workspace || !origin || !guard() || (target.harnessId !== 'kun' && !route.credentialMode)) return null
  const id = await get().createThread({ forceNew: true, workspaceRoot: workspace, agentSurface: 'code', useWorktreePool: false,
    ...route, model, activationGuard: guard, handoffId: intent.id })
  const state = get()
  if (!id || id === origin || state.activeThreadId !== id || !intent.current()) return null
  return { id, ready: idleChat(state) && handoffWorkspace(state) === workspace && !threadHasComposerDraft(id) &&
    !state.blocks.some((item) => item.kind === 'user') && !state.threads.find(t => t.id === id)?.latestTurnId }
}

/** Manual handoffs never submit. The original draft stays keyed to the old thread. */
export async function switchChatSource(get: () => ChatState, target: ComposerSource, model: string,
  summary: string, canActivate: () => boolean, targetValid: () => boolean) {
  const previous = { ...get() }
  const before = routeSnapshot(previous)
  const execution = JSON.stringify(previous.composerExecutionSettings)
  const intent = beginSourceSwitch(get)
  const unchanged = () => canActivate() && targetValid() && before === routeSnapshot(get()) &&
    JSON.stringify(get().composerExecutionSettings) === execution
  const chat = await openIsolatedChat(get, target, model, intent, unchanged)
  if (!chat) return false
  if (!chat.ready || !targetValid()) {
    await restoreSource(get, previous, chat.id, intent.current)
    return false
  }
  applySource(get(), target, model)
  const live = get()
  if (!intent.current() || !targetValid() || live.activeThreadId !== chat.id || threadHasComposerDraft(chat.id)) return false
  if (summary.trim()) {
    // Applying the route can itself trigger store subscribers. Fail closed if the composer drifted.
    const route = sourceRoute(target)
    if (!idleChat(live) || live.composerModel !== model || (live.composerHarnessId || 'kun') !== route.harnessId ||
      (live.composerCredentialMode || '') !== (route.credentialMode || '') ||
      live.composerProviderId !== (route.gatewayBinding ? '' : route.providerId) ||
      JSON.stringify(live.composerGatewayBinding) !== JSON.stringify(route.gatewayBinding)) return false
    composerDraftFor(`thread:${chat.id}`).setState({ text: reviewedSummary(summary) })
  }
  return true
}

export function applySource(state: ChatState, source: ComposerSource, model: string) {
  const route = sourceRoute(source)
  state.setComposerHarness(route.harnessId, route.credentialMode)
  state.setComposerModel(model, route.gatewayBinding ? '' : route.providerId)
  if (route.gatewayBinding) state.setComposerGatewayBinding(route.gatewayBinding)
}

/** Never delete a candidate, steal focus back from another task or replace edits. */
export async function restoreSource(get: () => ChatState, previous: ChatState, destination: string,
  owns: () => boolean) {
  const origin = previous.activeThreadId
  if (!origin || !owns() || !idleChat(get()) || get().activeThreadId !== destination) return false
  if (destination !== origin) {
    if (threadHasComposerDraft(destination) || !get().threads.some(t => t.id === origin && !t.archived)) return false
    const selectionGuard = () => owns() && get().route === 'chat' && (get().activeThreadId === origin ||
      (get().activeThreadId === destination && idleChat(get()) && !threadHasComposerDraft(destination)))
    await get().selectThread(origin, { selectionGuard })
    // Real selection restores the thread's own route and draft, including any later edits.
    if (!owns() || !idleChat(get()) || get().activeThreadId !== origin) return false
    if (get().composerHarnessId === previous.composerHarnessId && get().composerModel === previous.composerModel &&
      get().composerProviderId === previous.composerProviderId && get().composerCredentialMode === previous.composerCredentialMode) return true
    if (get().composerHarnessId !== previous.composerHarnessId || get().composerCredentialMode !== previous.composerCredentialMode) {
      get().setComposerHarness(previous.composerHarnessId, previous.composerCredentialMode)
    }
  }
  get().setComposerModel(previous.composerModel, previous.composerProviderId)
  if (previous.composerGatewayBinding) get().setComposerGatewayBinding(previous.composerGatewayBinding)
  return true
}
