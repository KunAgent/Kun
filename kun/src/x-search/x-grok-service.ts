import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import type { XGrokAuthorization } from '../contracts/x-grok.js'
import { assertManagerAtomicJsonPath, AtomicJsonFile } from '../extensions/atomic-json.js'
import { raceProbeAbort } from '../harness/probe-abort.js'
import { isEncryptedEnvelope, type SecretEncryptor } from '../security/secret-store.js'
import { findGrokCli, runGrokCli, XGrokError } from './grok-cli.js'

const CREDENTIAL_CONTEXT = 'kun-x-grok:v1'
const CredentialEnvelope = z.object({ schemaVersion: z.literal(1), __enc: z.string().refine(isEncryptedEnvelope) }).strict()
type CredentialEnvelope = z.infer<typeof CredentialEnvelope>
type Operation = { controller: AbortController; done: Promise<unknown> }
const MAX_PENDING_QUERIES = 3

/** Owns one local Grok grant. Searches are serialized so refresh rotation cannot race a second CLI. */
export class XGrokService {
  private readonly credentials: AtomicJsonFile<CredentialEnvelope | null>
  private authorization?: XGrokAuthorization
  private operation?: Operation
  private queries = Promise.resolve()
  private queryLifetime = new AbortController()
  private pendingQueries = 0
  private disconnecting?: Promise<void>
  private connected = false
  private errorCode?: string
  private closed = false

  constructor(dataDir: string, private readonly encryptor: SecretEncryptor) {
    const path = join(dataDir, 'mcp-oauth', 'native-x-grok.json')
    assertManagerAtomicJsonPath(path)
    this.credentials = new AtomicJsonFile(path, (value) => value === null ? null : CredentialEnvelope.parse(value), false)
  }

  async initialize(): Promise<void> {
    try { this.connected = Boolean(await this.credentials.read(() => null)) }
    catch { this.errorCode = 'credential_store_unavailable' }
  }

  isConnected(): boolean { return this.connected && !this.closed && !this.disconnecting }

  async status() {
    const installed = Boolean(await findGrokCli())
    return {
      installed,
      connected: this.isConnected(),
      pendingAttemptId: this.authorization?.status === 'pending' ? this.authorization.id : undefined,
      errorCode: this.errorCode
    }
  }

  connect(): string {
    this.assertAvailable()
    if (this.authorization?.status === 'pending') return this.authorization.id
    if (this.connected) {
      this.authorization = { id: randomUUID(), status: 'connected' }
      return this.authorization.id
    }
    const authorization: XGrokAuthorization = { id: randomUUID(), status: 'pending' }
    this.authorization = authorization
    this.errorCode = undefined
    const controller = new AbortController()
    const done = this.login(authorization, controller.signal).finally(() => { this.operation = undefined })
    this.operation = { controller, done }
    return authorization.id
  }

  pollAttempt(id: string): XGrokAuthorization | undefined {
    return this.authorization?.id === id ? { ...this.authorization } : undefined
  }

  async cancelAttempt(id: string): Promise<void> {
    if (this.authorization?.id !== id || this.authorization.status !== 'pending') return
    await this.stopOperation()
  }

  async disconnect(): Promise<void> {
    if (this.disconnecting) return this.disconnecting
    this.queryLifetime.abort()
    this.queryLifetime = new AbortController()
    this.disconnecting = this.clearConnection().finally(() => { this.disconnecting = undefined })
    return this.disconnecting
  }

  async dispose(): Promise<void> {
    this.closed = true
    this.queryLifetime.abort()
    await Promise.allSettled([this.stopOperation(), this.disconnecting])
  }

  async query(prompt: string, schema: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted()
    if (!this.isConnected()) throw new XGrokError('sign_in_required', 'Connect X through Grok in Kun’s connected apps.')
    if (this.pendingQueries >= MAX_PENDING_QUERIES) throw new XGrokError('busy', 'Too many X lookups are waiting. Try again shortly.')
    const querySignal = AbortSignal.any([signal, this.queryLifetime.signal])
    this.pendingQueries++
    const task = this.queries.then(() => this.runQuery(prompt, schema, querySignal))
      .finally(() => { this.pendingQueries-- })
    this.queries = task.then(() => undefined, () => undefined)
    return raceProbeAbort(task, querySignal)
  }

  private async runQuery(prompt: string, schema: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted()
    this.assertAvailable()
    if (!this.isConnected()) throw new XGrokError('sign_in_required', 'Reconnect X through Grok in Kun’s connected apps.')
    const controller = new AbortController()
    const done = this.search(prompt, schema, AbortSignal.any([signal, controller.signal]))
      .finally(() => { this.operation = undefined })
    this.operation = { controller, done }
    return done
  }

  private assertAvailable() {
    if (this.closed || this.disconnecting) throw new XGrokError('busy', 'The X connection is closing.')
    if (this.operation && this.authorization?.status !== 'pending') {
      throw new XGrokError('busy', 'Another X query is in progress. Try again when it completes.')
    }
  }

  private async requireExecutable(): Promise<string> {
    const executable = await findGrokCli()
    if (!executable) throw new XGrokError('cli_missing', 'Install Grok CLI before connecting X.')
    return executable
  }

  private async login(authorization: XGrokAuthorization, signal: AbortSignal): Promise<void> {
    try {
      const executable = await this.requireExecutable()
      const result = await runGrokCli({ executable, signal, operation: { kind: 'login',
        onChallenge: (challenge) => { if (!signal.aborted) Object.assign(authorization, challenge) } } })
      signal.throwIfAborted()
      await this.saveCredentials(result.auth, signal)
      this.connected = true
      this.authorization = { id: authorization.id, status: 'connected' }
    } catch (error) {
      if (signal.aborted) {
        this.authorization = { id: authorization.id, status: 'cancelled' }
      } else {
        this.errorCode = error instanceof XGrokError ? error.code : 'credential_store_unavailable'
        this.authorization = { id: authorization.id, status: 'error', errorCode: this.errorCode }
      }
    }
  }

  private async search(prompt: string, schema: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    try {
      const executable = await this.requireExecutable()
      const stored = await this.credentials.read(() => null)
      if (!stored) throw new XGrokError('sign_in_required', 'Reconnect X through Grok in Kun’s connected apps.')
      const auth = this.encryptor.decrypt(stored.__enc, CREDENTIAL_CONTEXT)
      const result = await runGrokCli({ executable, signal, operation: { kind: 'query', auth, prompt, schema,
        onRefresh: (fresh) => this.saveCredentials(fresh) } })
      signal.throwIfAborted()
      this.errorCode = undefined
      return result.stdout
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof XGrokError)) throw new XGrokError('query_failed', 'Grok could not complete the X query.')
      if (error.code === 'sign_in_required') this.connected = false
      this.errorCode = error.code
      throw error
    }
  }

  private async saveCredentials(auth: string, signal?: AbortSignal): Promise<void> {
    await this.credentials.write({ schemaVersion: 1, __enc: this.encryptor.encrypt(auth, CREDENTIAL_CONTEXT) }, { signal })
  }

  private async stopOperation(): Promise<void> {
    const operation = this.operation
    operation?.controller.abort()
    await operation?.done.catch(() => undefined)
  }

  private async clearConnection(): Promise<void> {
    await this.stopOperation()
    // Wait for a possible refresh write before deleting the grant.
    await this.credentials.delete()
    this.connected = false
    this.authorization = undefined
    this.errorCode = undefined
  }
}
