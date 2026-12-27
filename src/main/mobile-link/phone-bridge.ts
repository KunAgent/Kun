import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import type { Socket } from '@kun/remote-protocol'
import type { LinkDependencies } from './service-dependencies'
import { LOCAL_DIRECT_OWNER } from './direct-owner'

const endpoint = 'https://api-kun-server.com/api/remote/v1/bridge'
export function phoneRoute(owner: string, device: string) {
  const key = createHash('sha256').update(`kun-bridge-v1:${owner}:${device}`).digest('hex')
  return `${endpoint.replace('https:', 'wss:')}/${key}/kun/direct`
}

// One virtual stream per phone. DirectHostConnection still performs the full
// encrypted handshake, including for reconnects and LAN-to-relay handoffs.
export class PhoneStream extends EventEmitter {
  private ended = false
  constructor(private tunnel: Socket, private id: string) { super() }
  get bufferedAmount() { return this.tunnel.bufferedAmount ?? 0 }
  send(data: string) {
    if (this.ended) throw Error('DISCONNECTED')
    this.tunnel.send(`${this.id}:${data}`)
  }
  terminate() {
    if (this.ended) return
    this.ended = true
    this.emit('close')
  }
  close(_code?: number) {
    if (this.ended) return
    this.terminate()
    try { this.tunnel.send(`-${this.id}`) } catch { /* already closed */ }
  }
}

export class PhoneBridge {
  private socket?: Socket
  private streams = new Map<string, PhoneStream>()
  private timer?: ReturnType<typeof setTimeout>
  private opening?: Promise<void>
  private generation = 0
  private lease?: string
  private online = false
  constructor(private deps: LinkDependencies, private owner: string, private device: string,
    private current: () => boolean, private accept: (stream: PhoneStream) => void,
    private needed: () => boolean) {}
  get connected() { return this.online }
  private async headers(lease: string) {
    if (!this.current() || this.owner === LOCAL_DIRECT_OWNER || this.deps.origin !== 'https://api-kun-server.com') throw Error('LOGIN_REQUIRED')
    await this.deps.requireMembership(this.owner)
    const token = await this.deps.account.accessToken()
    if (!token || !this.current()) throw Error('LOGIN_REQUIRED')
    return { Authorization: `Bearer ${token}`, 'X-Kun-Device': this.device, 'X-Kun-Bridge-Lease': lease }
  }
  start(): Promise<void> {
    if (this.online) return Promise.resolve()
    if (this.opening) return this.opening
    clearTimeout(this.timer)
    const generation = ++this.generation
    const task = this.connect(generation).catch(error => {
      if (generation === this.generation) this.retry()
      throw error
    }).finally(() => { if (this.opening === task) this.opening = undefined })
    this.opening = task
    return task
  }
  private retry() {
    this.stop()
    if (this.current() && this.needed()) this.timer = setTimeout(() => {
      if (this.current() && this.needed()) void this.start().catch(() => {})
    }, 15000)
  }
  private async connect(generation: number) {
    const lease = randomUUID()
    const headers = await this.headers(lease)
    if (generation !== this.generation || !this.current()) throw Error('ACCOUNT_CHANGED')
    const ws = this.deps.socket(`${endpoint.replace('https:', 'wss:')}/host`, headers)
    this.socket = ws
    await new Promise<void>((resolve, reject) => {
      const failed = () => {
        reject(Error('BRIDGE_OFFLINE'))
        if (ws === this.socket) this.retry()
      }
      ws.onerror = ws.onclose = failed
      ws.onopen = () => {
        if (ws !== this.socket || !this.current()) return failed()
        this.lease = lease
        this.online = true
        this.timer = setTimeout(() => void this.renew(ws, lease), 60000)
        resolve()
      }
      ws.onmessage = event => {
        if (this.socket !== ws || !this.current() || typeof event.data !== 'string') return
        const data = event.data
        if (/^\+\d+$/.test(data)) {
          const id = data.slice(1)
          if (this.streams.size >= 16 || this.streams.has(id)) return failed()
          const stream = new PhoneStream(ws, id)
          this.streams.set(id, stream)
          stream.once('close', () => this.streams.delete(id))
          try { this.accept(stream) } catch { stream.close() }
        } else if (data.startsWith('-')) this.streams.get(data.slice(1))?.terminate()
        else {
          const split = data.indexOf(':')
          if (split > 0) this.streams.get(data.slice(0, split))?.emit('message', data.slice(split + 1))
        }
      }
    })
  }
  private async renew(ws: Socket, lease: string) {
    if (ws !== this.socket) return
    if (!this.current() || !this.needed()) return this.stop()
    try {
      const headers = await this.headers(lease)
      if (ws !== this.socket) return
      const result = await (this.deps.sharedFetch ?? this.deps.fetch)(`${endpoint}/renew`, {
        method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(15000)
      })
      if (!result.ok) throw Error('BRIDGE_EXPIRED')
      if (ws === this.socket) this.timer = setTimeout(() => void this.renew(ws, lease), 60000)
    } catch { if (ws === this.socket) this.retry() }
  }
  async ice() {
    const lease = this.lease
    if (!lease || !this.online || !this.streams.size) throw Error('BRIDGE_OFFLINE')
    const headers = await this.headers(lease)
    if (lease !== this.lease) throw Error('ACCOUNT_CHANGED')
    const response = await (this.deps.sharedFetch ?? this.deps.fetch)(`${endpoint}/ice`, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(10000)
    })
    if (!response.ok) throw Error('ICE_UNAVAILABLE')
    const value = await response.json() as { schemaVersion: number; iceServers: unknown[]; expiresAt: number }
    if (lease !== this.lease || !this.current() || value.schemaVersion !== 1 || !Array.isArray(value.iceServers) ||
        !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= Date.now()) throw Error('ICE_UNAVAILABLE')
    return value
  }
  stop() {
    this.lease = undefined
    ++this.generation
    clearTimeout(this.timer)
    this.opening = undefined
    this.online = false
    const ws = this.socket
    this.socket = undefined
    for (const stream of this.streams.values()) stream.terminate()
    ws?.close()
  }
}
