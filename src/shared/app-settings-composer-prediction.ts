import { isProviderComposerChatModelId } from './app-settings-provider-core'
import type { ModelProviderProfileV1 } from './app-settings-types'

/** Whole-agent transports do not serve the Runtime's text utility route. */
export function composerPredictionModels(provider: ModelProviderProfileV1): string[] {
  if (provider.kind === 'agent-sdk' || provider.kind === 'antigravity-cli' || provider.kind === 'cursor-sdk') return []
  return provider.models.filter((model) => isProviderComposerChatModelId(provider, model))
}
