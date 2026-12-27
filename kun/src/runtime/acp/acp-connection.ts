/**
 * One ACP connection: an owned agent process plus its JSON-RPC channel and
 * the cached `initialize` result. A connection can
 * host many sessions; `session/update` notifications are fanned out to
 * per-session subscribers registered by the session manager.
 */
import { KUN_VERSION } from '../../version.js'
import { bindTurnMutationContext } from '../../manager/turn-mutation-context.js'
import type { AcpProcess } from './acp-process.js'
import { CursorCliAcpRpc, cursorPickerCapabilities } from './cursor-cli-acp.js'
import { acpDiagnosticText } from './acp-diagnostic-text.js'
import type { AcpJsonRpc, AcpDebugLog, AcpProcessExitInfo } from './acp-jsonrpc.js'
import { AcpNegotiatedRpc } from './acp-negotiated-rpc.js'
import {
  ACP_AGENT_METHODS,
  ACP_CLIENT_METHODS,
  ACP_PROTOCOL_VERSION,
  AcpError,
  AcpInitializeResultSchema,
  AcpSessionNotificationSchema,
  parseAcpResponse,
  parseAcpSessionNotification,
  type AcpInitializeResult,
  type SessionUpdate
} from './acp-schema.js'

const NotificationRouteSchema = AcpSessionNotificationSchema.pick({ sessionId: true })
const MAX_PENDING_SESSION_BUCKETS = 16
const PRE_READY_SESSION_UPDATES: ReadonlySet<string> = new Set([
  'available_commands_update',
  'config_option_update',
  'current_mode_update'
])

/** Cold starts include first-run bootstraps (OpenCode ~32s); see acp-readiness-probe. */
export const ACP_INITIALIZE_TIMEOUT_MS = 60_000

export type AcpSessionUpdateSink = (
  update: SessionUpdate | { sessionUpdate: string }
) => void

export type AcpSessionSubscriber = {
  onUpdate: AcpSessionUpdateSink
  /** Protocol-level parse failure for this session's traffic. */
  onError?: (error: AcpError) => void
}

export type AcpConnectionExit = AcpProcessExitInfo & { error: AcpError }

export class AcpConnection {
  readonly process: AcpProcess
  readonly rpc: AcpJsonRpc
  /** Pool key fragment: delegatedCredentialIdentity() of the resolved login. */
  readonly identity: string
  private initResultValue: AcpInitializeResult | undefined
  private readonly debug?: AcpDebugLog
  private readonly sessionSubscribers = new Map<string, Set<AcpSessionSubscriber>>()
  /** sessionId → owning Kun thread; used to mark bindings when we die. */
  private readonly sessionOwners = new Map<string, string>()
  /** In-flight `session/new` calls waiting to learn their sessionId. */
  private pendingNewSessions = 0
  /** Early state updates emitted by an agent before `session/new` resolves (latest per kind). */
  private readonly pendingSessionUpdates = new Map<string, Map<string, SessionUpdate | { sessionUpdate: string }>>()

  private constructor(input: {
    process: AcpProcess
    identity: string
    debug?: AcpDebugLog
  }) {
    this.process = input.process
    this.identity = input.identity
    this.debug = input.debug
    const Rpc = input.process.harnessId === 'cursor-cli' ? CursorCliAcpRpc : AcpNegotiatedRpc
    this.rpc = new Rpc({
      stdin: input.process.stdin!,
      stdout: input.process.stdout!,
      stderrTail: () => input.process.sanitizedStderrTail(),
      exitPromise: input.process.exit,
      debug: input.debug
    })
    this.rpc.onNotification(ACP_CLIENT_METHODS.sessionUpdate, (params) => {
      this.dispatchSessionUpdate(params)
    })
  }

  static start(input: {
    process: AcpProcess
    identity: string
    debug?: AcpDebugLog
  }): AcpConnection {
    return new AcpConnection(input)
  }

  /** True once the peer closed or the process exited. */
  get closed(): boolean {
    return this.rpc.closed
  }

  get initResult(): AcpInitializeResult | undefined {
    return this.initResultValue
  }

  onExit(listener: (exit: AcpConnectionExit) => void): () => void {
    return this.rpc.onClose((error) => {
      void this.process.exit.then((info) =>
        listener({ code: info.code, signal: info.signal, error })
      )
    })
  }

  /**
   * ACP handshake. Throws `harness_protocol_error` when the agent
   * reports a protocol version Kun does not speak.
   */
  async initialize(input: { timeoutMs?: number; fileWrites?: boolean } = {}): Promise<AcpInitializeResult> {
    const raw = await this.rpc.request(
      ACP_AGENT_METHODS.initialize,
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          ...(this.process.harnessId === 'cursor-cli' ? cursorPickerCapabilities : {}),
          fs: { readTextFile: true, writeTextFile: input.fileWrites !== false },
          terminal: true,
          // Form elicitation only: url mode has no Kun surface.
          elicitation: { form: {} }
        },
        clientInfo: { name: 'kun', title: 'Kun', version: KUN_VERSION }
      },
      { timeoutMs: input.timeoutMs ?? ACP_INITIALIZE_TIMEOUT_MS }
    )
    const parsed = parseAcpResponse('initialize response', AcpInitializeResultSchema, raw)
    if (parsed.protocolVersion !== ACP_PROTOCOL_VERSION && parsed.protocolVersion !== 2) {
      throw new AcpError(
        'harness_protocol_error',
        `protocol_version_unsupported: agent reported ${parsed.protocolVersion}, Kun speaks ${ACP_PROTOCOL_VERSION} and v2 preview`
      )
    }
    this.initResultValue = parsed
    return parsed
  }

  subscribeSession(sessionId: string, subscriber: AcpSessionSubscriber): () => void {
    let set = this.sessionSubscribers.get(sessionId)
    if (!set) {
      set = new Set()
      this.sessionSubscribers.set(sessionId, set)
    }
    const bound = { onUpdate: bindTurnMutationContext(subscriber.onUpdate),
      ...(subscriber.onError ? { onError: bindTurnMutationContext(subscriber.onError) } : {}) }
    set.add(bound)
    return () => {
      set.delete(bound)
      if (set.size === 0) this.sessionSubscribers.delete(sessionId)
    }
  }

  /** Buffer small session-state updates while `session/new` has not returned its id yet. */
  beginPendingSession(): () => void {
    this.pendingNewSessions += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.pendingNewSessions = Math.max(0, this.pendingNewSessions - 1)
      if (this.pendingNewSessions === 0) this.pendingSessionUpdates.clear()
    }
  }

  /** Drain early session-state updates captured for `sessionId` during `session/new`. */
  takePendingSessionUpdates(sessionId: string): Array<SessionUpdate | { sessionUpdate: string }> {
    const bucket = this.pendingSessionUpdates.get(sessionId)
    if (!bucket) return []
    this.pendingSessionUpdates.delete(sessionId)
    return [...bucket.values()]
  }

  ownsSession(sessionId: string): boolean {
    return this.sessionOwners.has(sessionId)
  }

  /** Record which Kun thread owns an ACP session (for exit marking). */
  registerSession(sessionId: string, threadId: string): void {
    const owner = this.sessionOwners.get(sessionId)
    if (owner !== undefined && owner !== threadId) {
      throw new AcpError('policy_denied', 'This ACP session is already bound to a different thread.')
    }
    this.sessionOwners.set(sessionId, threadId)
  }

  unregisterSession(sessionId: string): void {
    this.sessionOwners.delete(sessionId)
    this.sessionSubscribers.delete(sessionId)
  }

  /** Threads whose sessions were hosted here — all need rebasing on exit. */
  sessionThreadIds(): string[] {
    return [...new Set(this.sessionOwners.values())]
  }

  async close(graceMs = 1_000): Promise<void> {
    this.rpc.close()
    await this.process.stop(graceMs)
  }

  private dispatchSessionUpdate(params: unknown): void {
    let notification: ReturnType<typeof parseAcpSessionNotification>
    try {
      notification = parseAcpSessionNotification(params)
    } catch (error) {
      const acpError =
        error instanceof AcpError
          ? error
          : new AcpError('harness_protocol_error', String(error))
      this.debug?.({
        direction: 'note',
        summary: `rejected session/update: ${acpDiagnosticText(acpError.message, 512)}`
      })
      // Only an unrouteable notification fails every live session on the connection.
      const route = NotificationRouteSchema.safeParse(params)
      const targets = route.success
        ? [this.sessionSubscribers.get(route.data.sessionId)]
        : this.sessionSubscribers.values()
      for (const set of targets) {
        for (const subscriber of set ?? []) subscriber.onError?.(acpError)
      }
      return
    }
    const set = this.sessionSubscribers.get(notification.sessionId)
    if (!set?.size) {
      if (this.pendingNewSessions > 0 && PRE_READY_SESSION_UPDATES.has(notification.update.sessionUpdate)) {
        let bucket = this.pendingSessionUpdates.get(notification.sessionId)
        if (!bucket) {
          if (this.pendingSessionUpdates.size >= MAX_PENDING_SESSION_BUCKETS) {
            const oldest = this.pendingSessionUpdates.keys().next().value
            if (oldest !== undefined) this.pendingSessionUpdates.delete(oldest)
          }
          bucket = new Map()
          this.pendingSessionUpdates.set(notification.sessionId, bucket)
        }
        bucket.set(notification.update.sessionUpdate, notification.update)
      }
      return
    }
    for (const subscriber of [...set]) {
      subscriber.onUpdate(notification.update)
    }
  }
}
