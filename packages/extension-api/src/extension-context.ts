import { z } from 'zod'
import { ProviderBindingSchema } from './accounts.js'
import { ExtensionApiError } from './errors.js'
import {
  ActivationContextDataSchema,
  DisposableStore,
  type ActivationContextData,
  type Event,
  type WorkspaceContext
} from './lifecycle.js'
import {
  type AgentApi,
  type AuthenticationApi,
  type CommandsApi,
  type ConfigurationApi,
  type HostTransport,
  type JobsApi,
  type MediaApi,
  type ModelProvidersApi,
  type NetworkApi,
  type SecretStorageApi,
  type StorageApi,
  type ThreadsApi,
  type ToolsApi,
  type UiApi,
  type WorkspaceApi
} from './services.js'

import { ExtensionHostClient } from './client.js'
import type { RoomsApi } from './rooms.js'

export interface ExtensionContext extends ActivationContextData {
  readonly subscriptions: DisposableStore
  readonly onDidError: Event<ExtensionApiError>
  readonly commands: CommandsApi
  readonly storage: StorageApi
  readonly secrets: SecretStorageApi
  readonly configuration: ConfigurationApi
  readonly network: NetworkApi
  readonly ui: UiApi
  readonly agent: AgentApi
  readonly rooms: RoomsApi
  readonly threads: ThreadsApi
  readonly tools: ToolsApi
  readonly modelProviders: ModelProvidersApi
  readonly authentication: AuthenticationApi
  readonly media: MediaApi
  readonly jobs: JobsApi
  readonly workspace: WorkspaceApi
  readonly workspaceContext?: WorkspaceContext
}

export function createExtensionContext(
  transport: HostTransport,
  data: ActivationContextData,
  client = new ExtensionHostClient(transport)
): ExtensionContext {
  const parsed = ActivationContextDataSchema.parse(data)
  const subscriptions = new DisposableStore()
  subscriptions.add(client)
  return {
    ...parsed,
    subscriptions,
    onDidError: client.onDidError,
    commands: client.commands,
    storage: client.storage,
    secrets: client.secrets,
    configuration: client.configuration,
    network: client.network,
    ui: client.ui,
    agent: client.agent,
    rooms: client.rooms,
    threads: client.threads,
    tools: client.tools,
    modelProviders: client.modelProviders,
    authentication: client.authentication,
    media: client.media,
    jobs: client.jobs,
    workspace: client.workspace
  }
}
