import { AcpJsonRpc, ACP_DEFAULT_REQUEST_TIMEOUT_MS, type AcpRequestHandler, type AcpNotificationHandler } from './acp-jsonrpc.js'
import { AcpError, ACP_AGENT_METHODS as Agent, ACP_CLIENT_METHODS as Client } from './acp-schema.js'
import { acpDiagnosticText } from './acp-diagnostic-text.js'

type Fields = Record<string, unknown>
type Options = { timeoutMs?: number; signal?: AbortSignal }
function record(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function fields(value: unknown): Fields { return record(value) ? value : {} }

// Normalize only declared capabilities. In particular a malformed additionalDirectories
// advertisement must never grant access to a second workspace.
function normalizeHello(raw: Fields) {
  const session = fields(fields(raw.capabilities).session)
  const prompt = fields(session.prompt)
  const mcp = fields(session.mcp)
  return {
    protocolVersion: 2, agentInfo: raw.info,
    agentCapabilities: {
      loadSession: record(fields(raw.capabilities).session),
      // In v2 list and resume are baseline methods of the session capability.
      sessionCapabilities: record(fields(raw.capabilities).session) ? { ...session, list: {}, resume: {} } : {},
      promptCapabilities: { image: record(prompt.image), audio: record(prompt.audio), embeddedContext: record(prompt.embeddedContext) },
      mcpCapabilities: { stdio: record(mcp.stdio), http: record(mcp.http) }
    },
    authMethods: Array.isArray(raw.authMethods) ? raw.authMethods.map(method => ({ ...fields(method), id: fields(method).methodId })) : []
  }
}

function normalizeOptions(data: unknown) {
  if (!record(data) || !Array.isArray(data.configOptions)) return data
  return { ...data, configOptions: data.configOptions.filter(option =>
    option?.type === 'select' || option?.type === 'boolean').map(option => ({ ...option, id: option.configId ?? option.id })) }
}

/** Bridge the ACP v2 preview wire protocol to the runtime's v1-shaped session API. */
export class AcpNegotiatedRpc extends AcpJsonRpc {
  private preview = false
  private readonly idle = new Map<string, (state: Fields) => void>()

  override async request<T = unknown>(method: string, params?: unknown, options: Options = {}): Promise<T> {
    const p = fields(params)
    if (method === Agent.initialize) return await this.handshake(p, options) as T
    if (!this.preview) return super.request<T>(method, params, options)
    if (method === Agent.sessionPrompt) return await this.prompt(p, options) as T
    if (method === Agent.authenticate) return super.request<T>('auth/login', params, options)
    if (method === Agent.sessionNew || method === Agent.sessionLoad) {
      const resume = method === Agent.sessionLoad
      const mcpServers = Array.isArray(p.mcpServers) ? p.mcpServers.map(server =>
        record(server) && !server.type ? { ...server, type: 'stdio' } : server) : []
      return normalizeOptions(await super.request(resume ? 'session/resume' : method,
        { ...p, mcpServers, ...(resume ? { replayFrom: { type: 'start' } } : {}) }, options)) as T
    }
    if (method === Agent.sessionSetConfigOption) {
      return normalizeOptions(await super.request(method, {
        ...p, type: typeof p.value === 'boolean' ? 'boolean' : 'id'
      }, options)) as T
    }
    return super.request<T>(method, params, options)
  }

  private async handshake(p: Fields, options: Options): Promise<unknown> {
    const deadline = Date.now() + (options.timeoutMs ?? ACP_DEFAULT_REQUEST_TIMEOUT_MS)
    let raw: unknown
    try {
      raw = await super.request(Agent.initialize, {
        ...p, protocolVersion: 2, info: p.clientInfo,
        capabilities: { elicitation: fields(p.clientCapabilities).elicitation }
      }, options)
    } catch (error) {
      // Only retry an explicit negotiation rejection, never auth failures, timeouts or prompts.
      if (!(error instanceof AcpError) || error.code !== 'agent_error' ||
          (error.rpcCode !== -32602 && !/unsupported protocol version|protocol version .*not supported/i.test(error.message)) ||
          deadline <= Date.now() || this.closed) throw error
      raw = await super.request(Agent.initialize, p, { ...options, timeoutMs: Math.max(1, deadline - Date.now()) })
    }
    if (!record(raw) || raw.protocolVersion !== 2) return raw
    if (record(raw.info) && typeof raw.info.name === 'string' && raw.info.name.trim()) {
      this.preview = true
      return normalizeHello(raw)
    }
    // Some legacy peers echo the client's version despite using agentInfo/agentCapabilities.
    if (!('info' in raw) && record(raw.agentInfo) && record(raw.agentCapabilities)) return { ...raw, protocolVersion: 1 }
    throw new AcpError('harness_protocol_error', 'Unrecognized ACP v2 initialization response')
  }

  private async prompt(p: Fields, options: Options): Promise<unknown> {
    const id = p.sessionId
    if (typeof id !== 'string' || !id || this.idle.has(id)) {
      throw new AcpError('harness_protocol_error', 'ACP v2 requires one active prompt per session')
    }
    const signal = options.signal
    const timeout = options.timeoutMs ?? ACP_DEFAULT_REQUEST_TIMEOUT_MS
    const deadline = Date.now() + timeout
    let dispose: (() => void) | undefined
    let receive!: (state: Fields) => void
    const completed = new Promise<Fields>(resolve => { receive = resolve })
    // An idle notification may be in the same stdio chunk as (or precede) the ack.
    this.idle.set(id, receive)
    try {
      await super.request(Agent.sessionPrompt, p, options)
      const state = await new Promise<Fields>((resolve, reject) => {
        const abort = () => reject(new AcpError('request_aborted', 'ACP v2 prompt aborted'))
        const timer = setTimeout(() => reject(new AcpError('request_timeout', 'ACP v2 session did not become idle')), Math.max(1, deadline - Date.now()))
        const off = this.onClose(reject)
        signal?.addEventListener('abort', abort, { once: true })
        const cleanup = () => { off(); clearTimeout(timer); signal?.removeEventListener('abort', abort) }
        completed.then(resolve)
        if (signal?.aborted) abort()
        // Keep cleanup available on timeout, abort and peer closure too.
        dispose = cleanup
      })
      if (state.error != null) {
        const message = fields(state.error).message
        throw new AcpError('agent_error', typeof message === 'string' ? acpDiagnosticText(message) : 'ACP v2 prompt failed')
      }
      return { stopReason: state.stopReason ?? 'end_turn', usage: state.usage, _meta: state._meta }
    } finally {
      dispose?.()
      this.idle.delete(id)
    }
  }

  override onNotification(method: string, handler: AcpNotificationHandler): this {
    if (method !== Client.sessionUpdate) return super.onNotification(method, handler)
    return super.onNotification(method, (params, ctx) => {
      if (!this.preview || !record(params) || !record(params.update)) return handler(params, ctx)
      const update = params.update
      const kind = update.sessionUpdate
      if (kind === 'state_update') {
        if (update.state === 'idle' && typeof params.sessionId === 'string') this.idle.get(params.sessionId)?.(update)
        return
      }
      if (kind === 'config_option_update') return handler({ ...params, update: normalizeOptions(update) }, ctx)
      if (kind === 'plan_update') return handler({ ...params, update: { ...update, sessionUpdate: 'plan' } }, ctx)
      if (kind === 'plan_removed') return handler({ ...params, update: { sessionUpdate: 'plan', entries: [] } }, ctx)
      if (kind === 'tool_call_content_chunk') return handler({ ...params, update: { ...update, sessionUpdate: 'tool_call_update', content: [update.content] } }, ctx)
      handler(params, ctx)
    })
  }

  override onRequest(method: string, handler: AcpRequestHandler): this {
    return super.onRequest(method, (params, ctx) => {
      if (!this.preview) return handler(params, ctx)
      if (method.startsWith('terminal/') || method.startsWith('fs/')) {
        throw new AcpError('policy_denied', 'Legacy client methods are not advertised on ACP v2', { rpcCode: -32601 })
      }
      if (method !== Client.requestPermission) return handler(params, ctx)
      const p = fields(params)
      const subject = fields(p.subject)
      if (subject.type === 'tool_call' && record(subject.toolCall)) return handler({ ...p, toolCall: subject.toolCall }, ctx)
      if (subject.type !== 'command') return { outcome: { outcome: 'cancelled' } }
      return handler({ ...p, toolCall: { toolCallId: subject.toolCallId ?? String(ctx.id), title: p.title, kind: 'execute', rawInput: subject } }, ctx)
    })
  }
}
