import type { ChatState, QueuedUserMessage, SendMessageOverrides } from './chat-store-types'
import type { AdeDraftSendSnapshot } from './chat-store-ade-send-snapshot'
import { activeClawChannel, accountIdForComposerSelection } from './chat-store-helpers'
import { fallbackComposerProviderIdForSend } from './chat-store-thread-action-helpers'
import { resolveSendHarnessSelection } from '../lib/ade-composer-harness'
import { useHarnessStore } from './harness-store'
import { managedAccountForRoute } from '../../../../kun/src/contracts/harness-accounts'

/** Resolve one direct turn from its captured ADE draft or current thread state. */
export function resolveDirectSendComposerSelection(input: {
  state: ChatState
  queued: QueuedUserMessage | undefined
  overrides: Parameters<ChatState['sendMessage']>[2]
  adeEligible: boolean
  adeDraft: AdeDraftSendSnapshot | undefined
  codeDraftComposer?: AdeDraftSendSnapshot['composer']
}) {
  const { queued, overrides, adeEligible, adeDraft, codeDraftComposer } = input
  const state = adeDraft ? { ...input.state, ...adeDraft.composer }
    : codeDraftComposer ? { ...input.state, ...codeDraftComposer } : input.state
  const clawModel = activeClawChannel(state)?.model
  const overrideModel = overrides?.model?.trim()
  const composerModel = queued ? queued.model ?? '' : overrideModel ??
    (state.route === 'claw' && clawModel ? clawModel : state.composerModel.trim())
  const { harnessId: composerHarnessId, credentialMode: composerCredentialMode, gatewayBinding: composerGatewayBinding } =
    resolveSendHarnessSelection({
      queued, overrides, adeEligible,
      composerHarnessId: state.composerHarnessId,
      composerCredentialMode: state.composerCredentialMode, composerGatewayBinding: state.composerGatewayBinding
    })
  const nativeLogin = composerHarnessId !== 'kun' && composerCredentialMode === 'native-login'
  const externalProvider = Boolean(composerHarnessId && composerHarnessId !== 'kun')
  // Native profiles can explicitly name an SDK account. Preserve that route,
  // but never infer an HTTP provider by matching its model name.
  const selectedProviderId = queued ? queued.providerId ?? '' : overrides?.providerId?.trim() ??
    (externalProvider ? state.composerProviderId.trim() : fallbackComposerProviderIdForSend(state))
  // An omitted provider inherits the thread account at admission. Explicitly
  // address the system profile while retaining the empty ID in UI state.
  const composerProviderId = composerGatewayBinding ? '' : nativeLogin ? selectedProviderId || 'default' : selectedProviderId
  const managed = composerProviderId && composerProviderId !== 'default' && managedAccountForRoute(composerHarnessId, composerCredentialMode)
  const composerAccountId = composerGatewayBinding || (nativeLogin && !managed) ? ''
    : queued ? queued.accountId ?? '' : overrides?.accountId?.trim() ?? (
      managed === 'claude-code' ? useHarnessStore.getState().claudeAccounts?.find((a) => a.id === composerProviderId)?.accountId ?? ''
        : managed === 'cursor' ? useHarnessStore.getState().providerGroups.cursor?.groups.find((g) => g.providerId === composerProviderId)?.accountId ?? ''
          : accountIdForComposerSelection(state.composerModelGroups, composerProviderId, composerModel))
  return { composerModel, composerProviderId, composerAccountId,
    composerHarnessId, composerCredentialMode, ...(composerGatewayBinding ? { composerGatewayBinding } : {}) }
}

/**
 * Code sends always run on the composer's Agent. A Work send, or an artifact
 * chat panel send, does when that composer submits it; Work's own Kun flows
 * keep the native loop.
 */
export function sendFollowsComposerAgent(
  route: ChatState['route'],
  overrides: Pick<SendMessageOverrides, 'useComposerAgent'> | undefined
): boolean {
  return route === 'chat' || route === 'ade' ||
    ((route === 'write' || route === 'artifacts') && overrides?.useComposerAgent === true)
}

export function composerSelectionNeedsProvider(selection: ReturnType<typeof resolveDirectSendComposerSelection>): boolean {
  if ((selection.composerHarnessId === 'kun' || selection.composerGatewayBinding) && !selection.composerModel.trim()) return true
  return Boolean(selection.composerHarnessId && selection.composerHarnessId !== 'kun' &&
    ['provider', 'kun-gateway'].includes(selection.composerCredentialMode) && !selection.composerProviderId && !selection.composerGatewayBinding)
}
