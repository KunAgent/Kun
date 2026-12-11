import type { AttachmentContent } from '../attachments/attachment-store.js'
import type { AttachmentsCapabilityConfig } from '../contracts/capabilities.js'
import type { RuntimeFlavor, TurnMutationFence } from '../contracts/runtime-flavor.js'
import type { NativeFollowUpWriteScope } from './native-followup-write-scope.js'
import { tokenMatches } from './service-manager-router-auth.js'

export type InProcessManagerStoreName = 'thread' | 'session' | 'artifact' | 'memory' | 'graph' | 'attachment'

export type InProcessManagerEndpoint = {
  instanceId: string
  baseUrl: string
  managerToken: string
  dispatchStore(input: {
    store: InProcessManagerStoreName
    operation: string
    value: unknown
    turnFence?: TurnMutationFence
    followUp?: NativeFollowUpWriteScope
    signal?: AbortSignal
  }): Promise<unknown>
  createAttachmentBinary(input: {
    config: AttachmentsCapabilityConfig
    metadata: Record<string, unknown>
    data: Buffer
  }): Promise<unknown>
  resolveAttachmentBinary(input: {
    config: AttachmentsCapabilityConfig
    id: string
    scope: { threadId?: string; workspace?: string }
  }): Promise<AttachmentContent>
  readAtomicJsonConditional(
    path: string,
    ifNoneMatch?: string
  ): Promise<
    | { revision: number; etag: string; unchanged: true }
    | { revision: number; etag: string; value: unknown | null }
  >
  heartbeat(flavor: RuntimeFlavor, instanceId: string): Promise<boolean>
}

const REGISTRY_KEY = Symbol.for('kun.inProcessManagerRegistry')
const registryHost = globalThis as Record<symbol, Map<string, InProcessManagerEndpoint> | undefined>
const MAX_BINARY_META_BYTES = 8 * 1024 * 1024

function registry(): Map<string, InProcessManagerEndpoint> {
  return registryHost[REGISTRY_KEY] ??= new Map()
}

export function registerInProcessManager(endpoint: InProcessManagerEndpoint): () => void {
  const map = registry()
  map.set(endpoint.instanceId, endpoint)
  return () => {
    if (map.get(endpoint.instanceId) === endpoint) {
      map.delete(endpoint.instanceId)
    }
  }
}

export function resolveInProcessManager(identity: {
  instanceId: string
  baseUrl: string
  managerToken: string
}): InProcessManagerEndpoint | null {
  const endpoint = registry().get(identity.instanceId)
  if (!endpoint) return null
  if (endpoint.baseUrl !== identity.baseUrl) return null
  if (!tokenMatches(endpoint.managerToken, identity.managerToken)) return null
  return endpoint
}

export function resolveInProcessManagerByUrl(identity: {
  baseUrl: string
  token: string
}): InProcessManagerEndpoint | null {
  for (const endpoint of registry().values()) {
    if (endpoint.baseUrl === identity.baseUrl && tokenMatches(endpoint.managerToken, identity.token)) {
      return endpoint
    }
  }
  return null
}

/** Length-prefixed frame `[uint32BE metaBytes][UTF-8 JSON meta][raw binary payload]`. */
export function encodeBinaryAttachmentFrame(meta: unknown, data: Uint8Array): Buffer {
  const metaBytes = Buffer.from(JSON.stringify(meta), 'utf8')
  if (metaBytes.byteLength > MAX_BINARY_META_BYTES) {
    throw new Error(`attachment binary frame metadata exceeds ${MAX_BINARY_META_BYTES} bytes`)
  }
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32BE(metaBytes.byteLength, 0)
  return Buffer.concat([header, metaBytes, data], 4 + metaBytes.byteLength + data.byteLength)
}

export function decodeBinaryAttachmentBuffer(buffer: Buffer): { meta: unknown; data: Buffer } {
  if (buffer.byteLength < 4) {
    throw new Error('attachment binary frame is truncated')
  }
  const metaLength = buffer.readUInt32BE(0)
  if (metaLength < 2 || metaLength > MAX_BINARY_META_BYTES || 4 + metaLength > buffer.byteLength) {
    throw new Error('attachment binary frame metadata length is invalid')
  }
  const meta = JSON.parse(buffer.subarray(4, 4 + metaLength).toString('utf8')) as unknown
  const data = buffer.subarray(4 + metaLength)
  return { meta, data }
}
