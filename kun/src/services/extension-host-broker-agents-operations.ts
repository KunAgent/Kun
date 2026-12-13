import { randomUUID } from 'node:crypto'
import {
  AgentCancelRequestSchema,
  AgentCreateRunRequestSchema,
  AgentListRunEventsRequestSchema,
  AgentSteerRequestSchema,
  AgentSubscribeRequestSchema,
  ListOwnThreadsRequestSchema,
  type AgentRunEvent
} from '@kun/extension-api'
import type { JsonValue } from '../extensions/types.js'
import { extensionProviderBindingScope } from './extension-provider-account-store.js'
import type { ExtensionAgentEvent, ExtensionPrincipal } from './extension-agent-service.js'
import { type ExtensionHostBroker, RunIdSchema, ThreadIdSchema, SubscriptionIdSchema, registrationOwnedByPrincipal, normalizedRegistrationWorkspaceRoots, publicAgentRun, publicAgentEvent, publicOwnedThread, agentInputText, toJson } from './extension-host-broker-core.js'

export const extensionHostBrokerAgentsOperations = {
async agentGetRunOptions(this: ExtensionHostBroker, principal: ExtensionPrincipal) {
    return this['options'].agent.getRunOptions(principal)
  },

async agentCreateRun(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const input = AgentCreateRunRequestSchema.parse(params)
    let normalizedBinding = input.providerBinding
      ? { ...input.providerBinding, providerId: this['resolveProviderId'](principal, input.providerBinding.providerId) }
      : undefined
    if (!normalizedBinding && input.profileId) {
      const manifest = await this['options'].resolveManifest?.(principal.extensionId)
      const localProfileId = input.profileId.startsWith(`${principal.extensionId}/`)
        ? input.profileId.slice(principal.extensionId.length + 1)
        : input.profileId
      const profileBinding = manifest?.contributes.agentProfiles.find(
        (profile) => profile.id === localProfileId
      )?.providerBinding
      if (profileBinding) {
        const providerId = this['resolveProviderId'](principal, profileBinding.providerId)
        const stored = profileBinding.accountId
          ? undefined
          : await this['options'].providerAccounts.getBinding(
              extensionProviderBindingScope(input.workspace ?? principal.workspaceRoots[0]),
              providerId
            )
        if (
          !profileBinding.accountId &&
          (!stored ||
            stored.ownerExtensionId !== principal.extensionId ||
            stored.ownerExtensionVersion !== principal.extensionVersion)
        ) {
          throw new Error(`connected account binding is required for extension provider profile: ${localProfileId}`)
        }
        normalizedBinding = {
          providerId,
          accountId: profileBinding.accountId ?? stored!.binding.accountId,
          modelId: profileBinding.modelId
        }
      }
    }
    if (normalizedBinding) await this['options'].providerAccounts.validateBinding(normalizedBinding)
    const servicePrincipal = await this['expandPrincipalForBinding'](principal, normalizedBinding)
    const run = await this['options'].agent.createRun(servicePrincipal, {
      input: agentInputText(input.input),
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.workspace ? { workspace: input.workspace } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.profileId ? { profileId: input.profileId } : {}),
      ...(normalizedBinding ? { providerBinding: normalizedBinding } : {}),
      ...(input.budget ? { budget: {
        ...input.budget,
        ...(input.budget.maxEvents ? { maxRetainedEvents: input.budget.maxEvents } : {})
      } } : {}),
      ...(input.allowedTools ? { allowedTools: input.allowedTools } : {}),
      ...(input.visibility ? { visibility: input.visibility } : {})
    })
    return { run: publicAgentRun(run), createdThread: !input.threadId }
  },

async agentGetRun(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const { runId } = RunIdSchema.parse(params)
    return publicAgentRun(await this['options'].agent.getRun(principal, runId))
  },

async agentListRunEvents(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const input = AgentListRunEventsRequestSchema.parse(params)
    const page = await this['options'].agent.listRunEvents(principal, input)
    return {
      items: page.items.map(publicAgentEvent),
      cursor: page.cursor,
      hasMore: page.hasMore,
      historyIncomplete: page.historyIncomplete
    }
  },

async agentSubscribe(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const input = AgentSubscribeRequestSchema.parse(params)
    const subscriptionId = `agentsub_${randomUUID()}`
    const replay: AgentRunEvent[] = []
    let replaying = true
    let terminalSeen = false
    const listener = async (event: ExtensionAgentEvent) => {
      const projected = publicAgentEvent(event)
      if (replaying) replay.push(projected)
      else {
        const notification = toJson({ subscriptionId, event: projected })
        try {
          if (principal.viewSessionId) {
            if (!this['options'].notifyView) throw new Error('View notification bridge is unavailable')
            await this['options'].notifyView({
              principal,
              method: 'agent.event',
              params: notification
            })
          } else {
            await this['options'].notifyExtension?.(
              principal,
              'agent.event',
              notification
            )
          }
        } catch (error) {
          const entry = this['subscriptions'].get(subscriptionId)
          if (entry) {
            entry.subscription.close()
            this['subscriptions'].delete(subscriptionId)
          }
          throw error
        }
      }
      if (projected.type === 'terminal') {
        terminalSeen = true
        const entry = this['subscriptions'].get(subscriptionId)
        if (entry) {
          entry.subscription.close()
          this['subscriptions'].delete(subscriptionId)
        }
      }
    }
    const subscription = await this['options'].agent.subscribe(principal, {
      runId: input.runId,
      afterSeq: input.afterSequence - 1
    }, listener)
    if (terminalSeen) subscription.close()
    else this['subscriptions'].set(subscriptionId, {
      extensionId: principal.extensionId,
      ...(principal.hostLifecycleNonce
        ? { hostLifecycleNonce: principal.hostLifecycleNonce }
        : {}),
      ...(principal.viewSessionId ? { viewSessionId: principal.viewSessionId } : {}),
      workspaceRoots: normalizedRegistrationWorkspaceRoots(principal.workspaceRoots),
      subscription
    })
    replaying = false
    return { subscriptionId, replay }
  },

agentUnsubscribe(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const { subscriptionId } = SubscriptionIdSchema.parse(params)
    const entry = this['subscriptions'].get(subscriptionId)
    if (entry && registrationOwnedByPrincipal(entry, principal)) {
      entry.subscription.close()
      this['subscriptions'].delete(subscriptionId)
    }
    return null
  },

async agentSteer(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const input = AgentSteerRequestSchema.parse(params)
    await this['options'].agent.steer(principal, input.runId, agentInputText(input.input))
    return { accepted: true, run: publicAgentRun(await this['options'].agent.getRun(principal, input.runId)) }
  },

async agentCancel(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const input = AgentCancelRequestSchema.parse(params)
    return { accepted: true, run: publicAgentRun(await this['options'].agent.cancel(principal, input.runId)) }
  },

async threadsListOwn(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const input = ListOwnThreadsRequestSchema.parse(params)
    const response = await this['options'].agent.listOwnThreads(principal, {
      limit: input.limit,
      cursor: input.cursor,
      ...(input.workspace ? { workspace: input.workspace } : {}),
      ...(input.state ? { state: input.state } : {})
    })
    return {
      items: response.items.map((thread) => publicOwnedThread(principal, thread)),
      page: {
        hasMore: Boolean(response.nextCursor),
        ...(response.nextCursor ? { nextCursor: response.nextCursor } : {})
      }
    }
  },

async threadsGetOwn(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const { threadId } = ThreadIdSchema.parse(params)
    return publicOwnedThread(principal, await this['options'].agent.getOwnThread(principal, threadId))
  },
}
