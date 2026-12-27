import type { StartTurnRequest } from '../contracts/turns.js'
import type { ThreadRecord } from '../contracts/threads.js'
import { requiresIsolatedSession } from '../contracts/execution-identity.js'
import { latestExecutedTurn, restartSourceIsCurrent } from '../domain/queue-execution-state.js'
import { defaultCredentialMode, legacyHarnessForProvider, resolveAdmissionHarness, resolveTurnHarness, type ProviderKindsView } from '../harness/resolve-turn-harness.js'
import { isInternalGraphWorker, unsupportedKunTurnIntent } from '../harness/kun-turn-intent.js'
import { TurnConflictError } from './turn-service-core.js'

/** Reject unsupported product intent before attachments, Graph drafts or queue records are written. */
export function resolveSupportedAdmissionRoute(input: {
  request: StartTurnRequest
  thread: ThreadRecord
  effectiveSurface: StartTurnRequest['agentSurface']
  providerKinds?: ProviderKindsView
  harnessCatalog?: import('./turn-service-core.js').TurnServiceDeps['harnessCatalog']
}) {
  const providerId = input.request.providerId?.trim() || input.thread.providerId?.trim() || 'default'
  const providerKinds = input.providerKinds ?? { byId: {}, defaultKind: 'http' }
  const harnessId = resolveAdmissionHarness({
    request: input.request,
    thread: input.thread,
    turnProviderId: providerId,
    providerKinds
  })
  if (harnessId === 'kun' && legacyHarnessForProvider(providerId, providerKinds) !== 'kun') {
    throw new TurnConflictError('Kun Agent cannot use an external Agent provider. Select a Kun model connection or enable and select the external Agent profile.')
  }
  const { thread, request, harnessCatalog } = input
  const inherited = thread.executionConfig?.route.harnessId === harnessId ? thread.executionConfig.route : undefined
  const credentialMode = request.credentialMode ?? inherited?.credentialMode ?? defaultCredentialMode(harnessId, harnessCatalog?.get(harnessId))
  const accountId = request.accountId?.trim() || (!request.providerId?.trim() || providerId === thread.providerId?.trim()
    ? thread.accountId?.trim() || undefined : undefined)
  const gatewayBinding = request.gatewayBinding ?? (!request.providerId?.trim() && credentialMode === 'kun-gateway'
    ? inherited?.gatewayBinding : undefined)
  const route = { harnessId, providerId, credentialMode, accountId, gatewayBinding }
  // Both immediate and queued GUI submissions pass here under the thread
  // lock, before attachment binding. Never synthesize a full history brief
  // just because another picker (or a stale window) changed the account.
  const expected = request.expectedLatestTurnId
  if (expected !== undefined) {
    const current = expected === null ? thread.turns.length === 0 && !thread.historyRefId
      : restartSourceIsCurrent(thread, expected) && !thread.turns.some(turn => turn.status === 'queued')
    if (!current || request.enqueueIfBusy || request.scheduledFor) {
      throw new TurnConflictError('Conversation changed before quota recovery. Check the latest turn.')
    }
  }
  const last = request.clientSurface === 'gui'
    ? latestExecutedTurn(thread) ?? thread.turns.find(turn => turn.status === 'queued') : undefined
  if (last) {
    const priorHarness = resolveTurnHarness(thread, last, providerKinds)
    const prior = { harnessId: priorHarness, providerId: last.providerId, accountId: last.accountId,
      credentialMode: last.credentialMode ?? defaultCredentialMode(priorHarness, harnessCatalog?.get(priorHarness)),
      gatewayBinding: last.gatewayBinding }
    if (requiresIsolatedSession(prior, route)) {
      throw new TurnConflictError('Agent or account changed. Start a new chat and review the handoff summary before continuing.')
    }
  }
  if (harnessId !== 'kun' && input.harnessCatalog) {
    if (!input.harnessCatalog.isProfileEnabled?.({ harnessId, credentialMode, providerId, gatewayBinding })) {
      throw new TurnConflictError(`Agent profile is disabled: ${harnessId}. Test and enable this profile in Agent settings.`)
    }
  }
  const error = unsupportedKunTurnIntent(harnessId, {
    ...input.request,
    mode: input.request.mode ?? input.thread.mode,
    agentSurface: input.effectiveSurface
  }, { graphWorker: isInternalGraphWorker(input.thread) })
  if (error) throw new TurnConflictError(error)
  return route
}
