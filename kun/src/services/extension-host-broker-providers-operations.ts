import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  ExtensionToolDeclarationSchema,
  JsonObjectSchema,
  ModelProviderDeclarationSchema,
  ToolResultSchema,
  type ModelProviderAdapter,
  type ModelProviderRequest,
  type ModelProviderStreamEvent
} from '@kun/extension-api'
import { extensionWorkspaceKey } from '../extensions/paths.js'
import type { JsonValue } from '../extensions/types.js'
import type { ExtensionPrincipal } from './extension-agent-service.js'
import { type ExtensionHostBroker, RegistrationRequestSchema, type ProviderStreamEntry, registrationOwnedByPrincipal, normalizedRegistrationWorkspaceRoots, providerCapabilities, resolveAuthentication, internalAuthenticationType, toolSideEffect, activationEventFor, requireManifestContribution, assertManifestDeclarationMatches, cancellationSignal, providerStreamKey, serializedQueueBytes, toJson, AsyncEventQueue } from './extension-host-broker-core.js'

export const extensionHostBrokerProvidersOperations = {
async registerTool(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const requestedDeclaration = ExtensionToolDeclarationSchema.parse(params)
    const manifest = await this['options'].resolveManifest?.(principal.extensionId)
    const declaration = requireManifestContribution(
      manifest?.contributes.tools,
      requestedDeclaration.id,
      'tool'
    )
    assertManifestDeclarationMatches(requestedDeclaration, declaration, 'tool')
    const registrationId = `tool_${randomUUID()}`
    const activationEvent = activationEventFor(manifest, `onTool:${declaration.id}`)
    const registration = await this['options'].tools.register(principal, {
      name: declaration.id,
      description: declaration.description,
      inputSchema: declaration.inputSchema,
      ...(declaration.outputSchema ? { outputSchema: declaration.outputSchema } : {}),
      sideEffect: toolSideEffect(declaration.sideEffects),
      idempotent: declaration.idempotent,
      ...(declaration.maxOutputBytes ? { maxOutputBytes: declaration.maxOutputBytes } : {})
    }, async (invocation) => {
      this['toolProgress'].set(invocation.invocationId, invocation.reportProgress)
      try {
        const result = ToolResultSchema.parse(await this['options'].invokeExtension(
          principal.extensionId,
          activationEvent,
          `tools.invoke:${registrationId}`,
          toJson({
            invocationId: invocation.invocationId,
            toolId: invocation.canonicalToolId,
            input: invocation.arguments,
            workspaceId: invocation.workspace,
            runId: invocation.turnId,
            threadId: invocation.threadId
          }),
          {
            signal: invocation.signal,
            workspaceRoots: [...principal.workspaceRoots]
          }
        ))
        if (result.generatedArtifacts?.length) {
          if (!this['options'].artifacts) {
            throw new Error('Generated artifact validation service is unavailable')
          }
          result.generatedArtifacts = await this['options'].artifacts.validateToolResult(
            principal,
            extensionWorkspaceKey(invocation.workspace),
            result.generatedArtifacts
          )
        }
        return { output: result, declaredOutput: result.content, isError: false }
      } finally {
        this['toolProgress'].delete(invocation.invocationId)
      }
    })
    this['tools'].set(registrationId, {
      extensionId: principal.extensionId,
      ...(principal.hostLifecycleNonce
        ? { hostLifecycleNonce: principal.hostLifecycleNonce }
        : {}),
      workspaceRoots: normalizedRegistrationWorkspaceRoots(principal.workspaceRoots),
      localId: declaration.id,
      activationEvent,
      dispose: registration.dispose
    })
    return { registrationId }
  },

unregisterTool(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const { registrationId } = RegistrationRequestSchema.parse(params)
    const registration = this['tools'].get(registrationId)
    if (registration && registrationOwnedByPrincipal(registration, principal)) {
      registration.dispose()
      this['tools'].delete(registrationId)
    }
    return null
  },

async registerProvider(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const requestedDeclaration = ModelProviderDeclarationSchema.parse(params)
    const manifest = await this['options'].resolveManifest?.(principal.extensionId)
    const declaration = requireManifestContribution(
      manifest?.contributes.modelProviders,
      requestedDeclaration.id,
      'model provider'
    )
    assertManifestDeclarationMatches(requestedDeclaration, declaration, 'model provider')
    const authentication = resolveAuthentication(manifest, declaration.authenticationProviderId)
    const definition = await this['options'].providerAccounts.registerProvider(principal, {
      id: declaration.id,
      displayName: declaration.displayName,
      ...(declaration.authenticationProviderId ? {
        authenticationProviderId: declaration.authenticationProviderId
      } : {}),
      authenticationScopes: authentication?.scopes ?? [],
      credentialHosts: declaration.credentialHosts,
      authTypes: [internalAuthenticationType(authentication?.type)],
      ...(authentication?.apiKey ? {
        apiKey: { headerName: authentication.apiKey.header, prefix: authentication.apiKey.prefix }
      } : authentication?.type === 'api-key' || authentication === undefined ? {
        apiKey: { headerName: 'Authorization', prefix: 'Bearer ' }
      } : {}),
      ...(authentication?.type === 'oauth2-pkce' ? {
        oauthPkce: {
          authorizationUrl: authentication.authorizationUrl!,
          tokenUrl: authentication.tokenUrl!,
          clientId: authentication.clientId!,
          redirectUri: authentication.redirectUri!,
          scopes: authentication.scopes ?? []
        }
      } : {}),
      ...(authentication?.type === 'device-code' ? {
        oauthDevice: {
          deviceAuthorizationUrl: authentication.deviceAuthorizationUrl!,
          tokenUrl: authentication.tokenUrl!,
          clientId: authentication.clientId!,
          scopes: authentication.scopes ?? []
        }
      } : {}),
      capabilities: providerCapabilities(declaration)
    })
    const registrationId = `provider_${randomUUID()}`
    const activationEvent = activationEventFor(manifest, `onProvider:${declaration.id}`)
    const adapter = this['remoteProviderAdapter'](
      principal,
      registrationId,
      activationEvent
    )
    let registration
    try {
      registration = await this['options'].modelProviders.register(principal, declaration, adapter)
    } catch (error) {
      await this['options'].providerAccounts.unregisterProvider(principal, definition.id).catch(() => undefined)
      throw error
    }
    this['providers'].set(registrationId, {
      extensionId: principal.extensionId,
      ...(principal.hostLifecycleNonce
        ? { hostLifecycleNonce: principal.hostLifecycleNonce }
        : {}),
      workspaceRoots: normalizedRegistrationWorkspaceRoots(principal.workspaceRoots),
      localId: declaration.id,
      providerId: definition.id,
      activationEvent,
      dispose: registration.dispose
    })
    await this['ensureProfiles'](principal, true)
    return { registrationId }
  },

async unregisterProvider(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const { registrationId } = RegistrationRequestSchema.parse(params)
    const registration = this['providers'].get(registrationId)
    if (registration && registrationOwnedByPrincipal(registration, principal)) {
      await registration.dispose()
      await this['options'].providerAccounts.unregisterProvider(principal, registration.providerId)
      this['providers'].delete(registrationId)
    }
    return null
  },

providerStatus(this: ExtensionHostBroker, principal: ExtensionPrincipal, params: JsonValue) {
    const { providerId } = z.strictObject({ providerId: z.string().min(1).max(129) }).parse(params)
    const entry = [...this['providers'].values()].find((registration) =>
      registration.extensionId === principal.extensionId &&
      (registration.providerId === providerId || registration.localId === providerId)
    )
    return {
      providerId: entry?.providerId ?? providerId,
      status: entry ? 'available' : 'unavailable',
      ...(entry ? {} : { message: 'Provider is not registered in the active Extension Host.' }),
      checkedAt: this['now']().toISOString()
    }
  },

remoteProviderAdapter(this: ExtensionHostBroker,
    principal: ExtensionPrincipal,
    registrationId: string,
    activationEvent: string
  ): ModelProviderAdapter {
    const invoke = (params: JsonValue, signal?: AbortSignal) => this['options'].invokeExtension(
      principal.extensionId,
      activationEvent,
      `modelProviders.invoke:${registrationId}`,
      params,
      { signal, workspaceRoots: [...principal.workspaceRoots] }
    )
    return {
      probe: async (binding, context) => z.object({
        ok: z.boolean(), latencyMs: z.number().optional(), message: z.string().optional(),
        details: JsonObjectSchema.optional()
      }).parse(await invoke(toJson({ operation: 'probe', binding }), cancellationSignal(context.cancellation))),
      listModels: async (binding, context) => z.array(z.unknown()).parse(
        await invoke(toJson({ operation: 'listModels', binding }), cancellationSignal(context.cancellation))
      ) as never,
      stream: (providerRequest, context) => this['remoteProviderStream'](
        principal,
        registrationId,
        activationEvent,
        providerRequest,
        cancellationSignal(context.cancellation)
      ),
      cancel: async (requestId) => {
        await invoke(toJson({ operation: 'cancel', requestId })).catch(() => undefined)
      },
      countTokens: async (providerRequest, context) => {
        const value = z.strictObject({ count: z.number().int().nonnegative() }).parse(await invoke(
          toJson({ operation: 'countTokens', request: providerRequest }),
          cancellationSignal(context.cancellation)
        ))
        return value.count
      }
    }
  },

async *remoteProviderStream(this: ExtensionHostBroker,
    principal: ExtensionPrincipal,
    registrationId: string,
    activationEvent: string,
    request: ModelProviderRequest,
    signal: AbortSignal
  ): AsyncIterable<ModelProviderStreamEvent> {
    const key = providerStreamKey(registrationId, request.requestId)
    if (this['providerStreams'].has(key)) throw new Error(`duplicate extension provider request: ${request.requestId}`)
    const queue = new AsyncEventQueue<ModelProviderStreamEvent>({
      maximumItems: this['providerStreamQueueEvents'],
      maximumBytes: this['providerStreamQueueBytes'],
      sizeOf: serializedQueueBytes
    })
    const controller = new AbortController()
    const forwardCancellation = () => controller.abort(signal.reason)
    if (signal.aborted) forwardCancellation()
    else signal.addEventListener('abort', forwardCancellation, { once: true })
    const entry: ProviderStreamEntry = {
      extensionId: principal.extensionId,
      ...(principal.hostLifecycleNonce
        ? { hostLifecycleNonce: principal.hostLifecycleNonce }
        : {}),
      registrationId,
      requestId: request.requestId,
      queue,
      controller,
      transportTerminal: false,
      invocationSettled: false
    }
    this['providerStreams'].set(key, entry)
    const invocation = this['options'].invokeExtension(
      principal.extensionId,
      activationEvent,
      `modelProviders.invoke:${registrationId}`,
      toJson({ operation: 'stream', request }),
      {
        signal: controller.signal,
        resetTimeoutOnStream: true,
        workspaceRoots: [...principal.workspaceRoots]
      }
    )
    void invocation.then(
      () => {
        entry.invocationSettled = true
        queue.end()
      },
      (error) => {
        entry.invocationSettled = true
        queue.fail(error)
      }
    )
    try {
      for await (const event of queue) yield event
    } finally {
      signal.removeEventListener('abort', forwardCancellation)
      if (this['providerStreams'].get(key) === entry) this['providerStreams'].delete(key)
      if (!entry.invocationSettled && !entry.transportTerminal && !controller.signal.aborted) {
        controller.abort(new Error('extension provider stream consumer closed'))
      }
      queue.close()
    }
  },
}
