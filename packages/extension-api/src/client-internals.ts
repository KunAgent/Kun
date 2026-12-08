import { z } from 'zod'
import { ProviderBindingSchema } from './accounts.js'
import { AgentRunEventSchema } from './agent.js'
import { JsonValueSchema, LocalIdSchema, type JsonValue } from './common.js'
import {
  ComposerContextAttachmentRequestSchema,
  ComposerContextAttachmentSchema
} from './composer-context.js'
import { ExtensionApiError } from './errors.js'
import { JobSnapshotSchema, type JobEvent, type JobSnapshot } from './jobs.js'
import { Emitter, toDisposable, type Disposable, type Event } from './lifecycle.js'
import {
  ModelProviderDeclarationSchema,
  ModelProviderRequestSchema,
  ModelProviderStreamEventSchema,
  ProviderModelSchema,
  ProviderProbeResultSchema,
  ProviderStatusSchema,
  type ModelProviderAdapter
} from './providers.js'
import {
  RoomEventsListRequestSchema,
  RoomEventsListResponseSchema,
  RoomListRequestSchema,
  RoomListResponseSchema,
  RoomMessagesListRequestSchema,
  RoomMessagesListResponseSchema,
  RoomTasksListRequestSchema,
  RoomTasksListResponseSchema,
  type RoomsApi
} from './rooms.js'
import {
  ConfigurationChangeEventSchema,
  HostMessageSchema,
  LocaleSchema,
  NetworkRequestSchema,
  NetworkResponseSchema,
  NotificationOptionsSchema,
  ThemeSchema,
  type CommandsApi,
  type ConfigurationApi,
  type HostRequestContext,
  type HostRequestOptions,
  type HostTransport,
  type NetworkApi,
  type ScopedStorageApi,
  type SecretStorageApi,
  type StorageApi,
  type UiApi
} from './services.js'
import { type CancellationToken } from './tools.js'

export const MAX_AGENT_REPLAY_EVENTS = 20_000
export const RegistrationResponseSchema = z.strictObject({ registrationId: z.string().min(1).max(256) })
export const SubscriptionResponseSchema = z.strictObject({
  subscriptionId: z.string().min(1).max(256),
  replay: z.array(AgentRunEventSchema).max(MAX_AGENT_REPLAY_EVENTS).default([])
})
export const AgentEventNotificationSchema = z.strictObject({
  subscriptionId: z.string().min(1).max(256),
  event: AgentRunEventSchema
})
export type PublicAgentRunEvent = z.infer<typeof AgentRunEventSchema>
export type AgentSubscriptionState = {
  emitter: Emitter<PublicAgentRunEvent>
  initialReplay: PublicAgentRunEvent[]
  buffered: PublicAgentRunEvent[]
  listenerCount: number
  deliveringBuffered: boolean
  lastDeliveredSequence: number
}

export type JobSubscriptionState = {
  emitter: Emitter<JobEvent>
  snapshot: JobSnapshot
  replayGap: boolean
  cursor: string
  complete: boolean
  initialReplay: JobEvent[]
  buffered: JobEvent[]
  listenerCount: number
  deliveringBuffered: boolean
  lastDeliveredSequence: number
}

export const MAX_BUFFERED_AGENT_EVENTS = 256
export const MAX_ORPHAN_AGENT_SUBSCRIPTIONS = 32
export const MAX_BUFFERED_JOB_EVENTS = 256
export const MAX_ORPHAN_JOB_SUBSCRIPTIONS = 32
export const StorageValueResponseSchema = z.strictObject({ found: z.boolean(), value: JsonValueSchema.optional() })
export const StorageDeleteResponseSchema = z.strictObject({ deleted: z.boolean() })
export const SecretValueResponseSchema = z.strictObject({ found: z.boolean(), value: z.string().optional() })
export const StringArraySchema = z.array(z.string())
export const OptionalStringResponseSchema = z.strictObject({ value: z.string().optional() })
export const SecretResponseSchema = z.strictObject({ secret: z.string() })

export const ProviderInvocationSchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('probe'), binding: ProviderBindingSchema }),
  z.strictObject({ operation: z.literal('listModels'), binding: ProviderBindingSchema }),
  z.strictObject({ operation: z.literal('stream'), request: ModelProviderRequestSchema }),
  z.strictObject({ operation: z.literal('cancel'), requestId: z.string().min(1).max(256) }),
  z.strictObject({ operation: z.literal('countTokens'), request: ModelProviderRequestSchema })
])

export const ProviderStreamPayloadSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('event'),
    registrationId: z.string().min(1).max(256),
    requestId: z.string().min(1).max(256),
    event: ModelProviderStreamEventSchema
  }),
  z.strictObject({
    kind: z.literal('end'),
    registrationId: z.string().min(1).max(256),
    requestId: z.string().min(1).max(256),
    outcome: z.enum(['ended', 'failed'])
  })
])

export function toWire(value: unknown): JsonValue {
  const serialized = JSON.stringify(value)
  return JsonValueSchema.parse(serialized === undefined ? null : JSON.parse(serialized))
}

export function cancellationFromContext(context: HostRequestContext): CancellationToken {
  return {
    get isCancellationRequested() {
      return context.signal?.aborted ?? false
    },
    onCancellationRequested(listener) {
      if (!context.signal) return toDisposable(() => undefined)
      if (context.signal.aborted) listener()
      context.signal.addEventListener('abort', listener, { once: true })
      return toDisposable(() => context.signal?.removeEventListener('abort', listener))
    }
  }
}

export function fallbackProviderStreamId(registrationId: string, requestId: string): string {
  const normalized = `${registrationId}_${requestId}`
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 119)
  return `p_${normalized || 'stream'}`
}

export async function requestParsed<T>(
  transport: HostTransport,
  method: string,
  params: unknown,
  schema: z.ZodType<T>,
  options?: HostRequestOptions
): Promise<T> {
  try {
    return schema.parse(await transport.request(method, toWire(params), options))
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new ExtensionApiError({
        code: 'PROTOCOL_ERROR',
        message: `Host returned an invalid ${method} response`,
        operation: method,
        retryable: false,
        details: { issues: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })) }
      })
    }
    throw ExtensionApiError.from(error, method)
  }
}

export class ScopedStorageClient implements ScopedStorageApi {
  constructor(
    private readonly transport: HostTransport,
    private readonly scope: 'global' | 'workspace'
  ) {}

  async get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined> {
    const response = await requestParsed(
      this.transport,
      'storage.get',
      { scope: this.scope, key },
      StorageValueResponseSchema
    )
    return response.found ? (response.value as T) : undefined
  }

  async set(key: string, value: JsonValue): Promise<void> {
    await this.transport.request('storage.set', toWire({ scope: this.scope, key, value }))
  }

  async delete(key: string): Promise<boolean> {
    return (
      await requestParsed(
        this.transport,
        'storage.delete',
        { scope: this.scope, key },
        StorageDeleteResponseSchema
      )
    ).deleted
  }

  keys(): Promise<string[]> {
    return requestParsed(this.transport, 'storage.keys', { scope: this.scope }, StringArraySchema)
  }
}

function appendBoundedSequenceEvent<T extends { sequence: number }>(
  events: T[],
  event: T,
  maxBuffered: number
): void {
  const existing = events.findIndex((candidate) => candidate.sequence === event.sequence)
  if (existing >= 0) events[existing] = event
  else events.push(event)
  events.sort((left, right) => left.sequence - right.sequence)
  if (events.length > maxBuffered) {
    events.splice(0, events.length - maxBuffered)
  }
}

function mergeSequenceEvents<T extends { sequence: number }>(
  replay: readonly T[],
  live: readonly T[]
): T[] {
  const bySequence = new Map<number, T>()
  for (const event of [...replay, ...live]) bySequence.set(event.sequence, event)
  return [...bySequence.values()].sort((left, right) => left.sequence - right.sequence)
}

export function appendBoundedAgentEvent(events: PublicAgentRunEvent[], event: PublicAgentRunEvent): void {
  appendBoundedSequenceEvent(events, event, MAX_BUFFERED_AGENT_EVENTS)
}

export function mergeAgentEvents(
  replay: readonly PublicAgentRunEvent[],
  live: readonly PublicAgentRunEvent[]
): PublicAgentRunEvent[] {
  return mergeSequenceEvents(replay, live)
}

export function appendBoundedJobEvent(events: JobEvent[], event: JobEvent): void {
  appendBoundedSequenceEvent(events, event, MAX_BUFFERED_JOB_EVENTS)
}

export function mergeJobEvents(replay: readonly JobEvent[], live: readonly JobEvent[]): JobEvent[] {
  return mergeSequenceEvents(replay, live)
}

export function updateJobSubscriptionState(state: JobSubscriptionState, event: JobEvent): void {
  state.lastDeliveredSequence = event.sequence
  state.cursor = event.cursor
  state.snapshot = JobSnapshotSchema.parse({
    ...state.snapshot,
    state: event.state,
    updatedAt: event.timestamp,
    executionAttempt: event.executionAttempt,
    latestCursor: event.cursor,
    progress: event.progress ?? state.snapshot.progress,
    result: event.result ?? state.snapshot.result,
    error: event.error ?? state.snapshot.error,
    terminalAt: ['completed', 'failed', 'cancelled', 'interrupted'].includes(event.state)
      ? event.timestamp
      : state.snapshot.terminalAt
  })
  state.complete = ['completed', 'failed', 'cancelled', 'interrupted'].includes(event.state)
}

export async function registerProvider(
  transport: HostTransport,
  declaration: z.infer<typeof ModelProviderDeclarationSchema>,
  adapter: ModelProviderAdapter
): Promise<Disposable> {
  const { registrationId } = await requestParsed(
    transport,
    'modelProviders.register',
    declaration,
    RegistrationResponseSchema
  )
  const localHandler = transport.registerHandler(
    `modelProviders.invoke:${registrationId}`,
    async (params, context) => {
      const invocation = ProviderInvocationSchema.parse(params)
      const operationContext = { cancellation: cancellationFromContext(context) }
      switch (invocation.operation) {
        case 'probe':
          return toWire(
            ProviderProbeResultSchema.parse(await adapter.probe(invocation.binding, operationContext))
          )
        case 'listModels':
          return toWire(
            z.array(ProviderModelSchema).parse(await adapter.listModels(invocation.binding, operationContext))
          )
        case 'stream': {
          if (transport.sendStream === undefined) {
            for await (const event of adapter.stream(invocation.request, operationContext)) {
              await transport.notify(
                'modelProviders.streamEvent',
                toWire({ registrationId, event: ModelProviderStreamEventSchema.parse(event) })
              )
            }
            return { accepted: true }
          }
          const sendStream = transport.sendStream.bind(transport)
          const streamId = context.requestId ?? fallbackProviderStreamId(
            registrationId,
            invocation.request.requestId
          )
          let terminalSent = false
          try {
            for await (const rawEvent of adapter.stream(invocation.request, operationContext)) {
              const event = ModelProviderStreamEventSchema.parse(rawEvent)
              const terminal = event.type === 'completed' || event.type === 'error'
              await sendStream(
                streamId,
                toWire(ProviderStreamPayloadSchema.parse({
                  kind: 'event',
                  registrationId,
                  requestId: invocation.request.requestId,
                  event
                })),
                terminal
              )
              if (terminal) {
                terminalSent = true
                break
              }
            }
            if (!terminalSent) {
              await sendStream(
                streamId,
                toWire(ProviderStreamPayloadSchema.parse({
                  kind: 'end',
                  registrationId,
                  requestId: invocation.request.requestId,
                  outcome: 'ended'
                })),
                true
              )
            }
          } catch (error) {
            if (!terminalSent) {
              await sendStream(
                streamId,
                toWire(ProviderStreamPayloadSchema.parse({
                  kind: 'end',
                  registrationId,
                  requestId: invocation.request.requestId,
                  outcome: 'failed'
                })),
                true
              ).catch(() => undefined)
            }
            throw error
          }
          return { accepted: true }
        }
        case 'cancel':
          await adapter.cancel(invocation.requestId)
          return { accepted: true }
        case 'countTokens':
          if (!adapter.countTokens) {
            throw new ExtensionApiError({
              code: 'UNSUPPORTED_CAPABILITY',
              message: 'Provider does not implement countTokens',
              operation: 'modelProviders.countTokens',
              retryable: false
            })
          }
          return toWire({ count: await adapter.countTokens(invocation.request, operationContext) })
      }
    }
  )
  return toDisposable(async () => {
    localHandler.dispose()
    await transport.request('modelProviders.unregister', toWire({ registrationId }))
  })
}

export function createRoomsApi(transport: HostTransport): RoomsApi {
  return {
    list: (request = {}) => requestParsed(
      transport, 'rooms.list', RoomListRequestSchema.parse(request), RoomListResponseSchema
    ),
    listMessages: (request) => requestParsed(
      transport, 'rooms.listMessages', RoomMessagesListRequestSchema.parse(request),
      RoomMessagesListResponseSchema
    ),
    listTasks: (request) => requestParsed(
      transport, 'rooms.listTasks', RoomTasksListRequestSchema.parse(request),
      RoomTasksListResponseSchema
    ),
    listEvents: (request) => requestParsed(
      transport, 'rooms.listEvents', RoomEventsListRequestSchema.parse(request),
      RoomEventsListResponseSchema
    )
  }
}

export function createCommandsApi(transport: HostTransport): CommandsApi {
  return {
    registerCommand: async (id, handler) => {
      LocalIdSchema.parse(id)
      const { registrationId } = await requestParsed(
        transport,
        'commands.register',
        { id },
        RegistrationResponseSchema
      )
      const localHandler = transport.registerHandler(`commands.invoke:${registrationId}`, async (params) =>
        toWire(await handler(params))
      )
      return toDisposable(async () => {
        localHandler.dispose()
        await transport.request('commands.unregister', toWire({ registrationId }))
      })
    },
    executeCommand: async (id, args) =>
      JsonValueSchema.parse(await transport.request('commands.execute', toWire({ id, args }))) as never
  }
}

export function createStorageApi(transport: HostTransport): StorageApi {
  return {
    global: new ScopedStorageClient(transport, 'global'),
    workspace: new ScopedStorageClient(transport, 'workspace')
  }
}

export function createSecretStorageApi(transport: HostTransport): SecretStorageApi {
  return {
    get: async (key) => {
      const response = await requestParsed(transport, 'secrets.get', { key }, SecretValueResponseSchema)
      return response.found ? response.value : undefined
    },
    set: async (key, value) => {
      await transport.request('secrets.set', toWire({ key, value }))
    },
    delete: async (key) => (
      await requestParsed(transport, 'secrets.delete', { key }, StorageDeleteResponseSchema)
    ).deleted
  }
}

export function createConfigurationApi(
  transport: HostTransport,
  onDidChange: Event<z.infer<typeof ConfigurationChangeEventSchema>>
): ConfigurationApi {
  return {
    onDidChange,
    get: async <T extends JsonValue = JsonValue>(sectionId: string, key: string) => {
      const response = await requestParsed(
        transport,
        'configuration.get',
        { sectionId, key },
        StorageValueResponseSchema
      )
      return response.found ? (response.value as T) : undefined
    },
    update: async (sectionId, key, value) => {
      await transport.request('configuration.update', toWire({ sectionId, key, value }))
    },
    keys: (sectionId) => requestParsed(transport, 'configuration.keys', { sectionId }, StringArraySchema)
  }
}

export function createNetworkApi(transport: HostTransport): NetworkApi {
  return {
    fetch: async (request, options) => {
      const parsed = NetworkRequestSchema.parse(request)
      try {
        return NetworkResponseSchema.parse(await transport.request('network.fetch', toWire(parsed), options))
      } catch (error) {
        throw ExtensionApiError.from(error, 'network.fetch')
      }
    }
  }
}

export function createUiApi(
  transport: HostTransport,
  events: {
    onDidChangeTheme: Event<z.infer<typeof ThemeSchema>>
    onDidChangeLocale: Event<z.infer<typeof LocaleSchema>>
    onDidReceiveMessage: Event<z.infer<typeof HostMessageSchema>>
    onDidChangeProviderStatus: Event<z.infer<typeof ProviderStatusSchema>>
  }
): UiApi {
  return {
    onDidChangeTheme: events.onDidChangeTheme,
    onDidChangeLocale: events.onDidChangeLocale,
    onDidReceiveMessage: events.onDidReceiveMessage,
    onDidChangeProviderStatus: events.onDidChangeProviderStatus,
    getTheme: () => requestParsed(transport, 'ui.getTheme', {}, ThemeSchema),
    getLocale: () => requestParsed(transport, 'ui.getLocale', {}, LocaleSchema),
    getViewState: async <T extends JsonValue = JsonValue>() => {
      const response = await requestParsed(transport, 'ui.getViewState', {}, StorageValueResponseSchema)
      return response.found ? (response.value as T) : undefined
    },
    setViewState: async (value) => {
      await transport.request('ui.setViewState', toWire({ value }))
    },
    postMessage: async (message) => {
      await transport.request('ui.postMessage', toWire(HostMessageSchema.parse(message)))
    },
    showNotification: async (options) =>
      (
        await requestParsed(
          transport,
          'ui.showNotification',
          NotificationOptionsSchema.parse(options),
          OptionalStringResponseSchema
        )
      ).value,
    attachComposerContext: (request) =>
      requestParsed(
        transport,
        'ui.attachComposerContext',
        ComposerContextAttachmentRequestSchema.parse(request),
        ComposerContextAttachmentSchema
      )
  }
}
