import { z } from 'zod'
import type { ClientOwnedRuntimeHandle } from '../cli/client-owned-runtime.js'
import {
  ClaudeSdkInstallStatusSchema,
  CreateThreadRequest,
  ModelConnectionConnectRequestSchema,
  ModelConnectionCliAuthRequestSchema,
  ModelConnectionCredentialRequestSchema,
  ModelConnectionOAuthStartRequestSchema,
  ModelConnectionOAuthStatusSchema,
  ModelConnectionPatchRequestSchema,
  ModelConnectionSelectRequestSchema,
  ModelConnectionSnapshotSchema,
  RuntimeInfoResponse,
  StartTurnRequest
} from '../contracts/index.js'
export type TuiConnection = {
  baseUrl: string
  runtimeToken: string
  runtimeInfo: z.infer<typeof RuntimeInfoResponse>
  discovered: boolean
  /** Verified pre-discovery GUI runtime with no shared model-connection API. */
  legacyGui?: boolean
  /** Present only when this TUI invocation started and owns the Runtime. */
  ownedRuntime?: ClientOwnedRuntimeHandle
  /**
   * Set when another live client already owned this profile and the TUI
   * attached to that client's Runtime instead of starting one. The TUI never
   * stops it; it ends when the owner exits.
   */
  attached?: { ownerKind?: string; pid: number }
}

/**
 * Model connection operations can be provided by the shared runtime HTTP API
 * or, during a rolling upgrade, by the local compatibility coordinator that
 * writes the same protected registry and hot-applies the verified legacy
 * runtime. Thread/session operations always remain HTTP/SSE runtime calls.
 */
export type ModelConnectionTransport = {
  modelConnections(): Promise<z.infer<typeof ModelConnectionSnapshotSchema>>
  subscribeModelConnections(input: {
    sinceRevision: number
    sinceMetadataRevision?: number
    signal: AbortSignal
    onSnapshot: (snapshot: z.infer<typeof ModelConnectionSnapshotSchema>) => void | Promise<void>
    onError?: (error: Error) => void
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  }): Promise<void>
  connectModel(input: z.input<typeof ModelConnectionConnectRequestSchema>): Promise<z.infer<typeof ModelConnectionSnapshotSchema>>
  patchModel(providerId: string, input: z.input<typeof ModelConnectionPatchRequestSchema>): Promise<z.infer<typeof ModelConnectionSnapshotSchema>>
  replaceModelCredential(providerId: string, input: z.input<typeof ModelConnectionCredentialRequestSchema>): Promise<z.infer<typeof ModelConnectionSnapshotSchema>>
  deleteModel(providerId: string, expectedRevision: number): Promise<z.infer<typeof ModelConnectionSnapshotSchema>>
  probeModel(providerId: string): Promise<{ ok: true; models: string[] }>
  selectModel(input: z.input<typeof ModelConnectionSelectRequestSchema>): Promise<z.infer<typeof ModelConnectionSnapshotSchema>>
  completeModelCliAuth(input: z.input<typeof ModelConnectionCliAuthRequestSchema>): Promise<z.infer<typeof ModelConnectionSnapshotSchema>>
  startModelOAuth(input: z.input<typeof ModelConnectionOAuthStartRequestSchema>): Promise<z.infer<typeof ModelConnectionOAuthStatusSchema>>
  modelOAuthStatus(sessionId: string): Promise<z.infer<typeof ModelConnectionOAuthStatusSchema>>
  submitModelOAuth(sessionId: string, code: string): Promise<z.infer<typeof ModelConnectionOAuthStatusSchema>>
  cancelModelOAuth(sessionId: string): Promise<z.infer<typeof ModelConnectionOAuthStatusSchema>>
  claudeSdkStatus(): Promise<z.infer<typeof ClaudeSdkInstallStatusSchema>>
  installClaudeSdk(): Promise<z.infer<typeof ClaudeSdkInstallStatusSchema>>
  close?(): Promise<void> | void
}

export class TuiClientError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
    readonly path?: string
  ) {
    super(message)
    this.name = 'TuiClientError'
  }
}
