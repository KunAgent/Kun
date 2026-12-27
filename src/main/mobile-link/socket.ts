import { kunClientHeaders } from '../kun-client-http'
import WebSocket from 'ws'
import { ProxyAgent } from 'proxy-agent'
import type { Socket } from '@kun/remote-protocol'
import { electronProxyRuleUrl, electronSystemProxyRules } from '../electron-system-proxy'

// Leave room for an 11 s upstream upgrade before RemoteClient's 15 s open deadline.
const personalRelay = /^wss:\/\/(?:(?!cf\.)[a-z][a-z0-9-]{0,30}[a-z0-9]\.relay\.)?api-kun-server\.com\/api\/remote\/v1\/ws$/

function relayUrl(value: string): URL {
  let url: URL
  try { url = new URL(value) } catch { throw new Error('INVALID_RELAY_URL') }
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('INVALID_RELAY_URL')
  return url
}

/** Use Chromium's effective policy, including PAC and bypass rules, for Node WSS. */
export async function mobileSocketProxy(
  value: string,
  resolveRules: (url: string) => Promise<string> = electronSystemProxyRules
): Promise<string> {
  const url = relayUrl(value)
  // The upgrade is an HTTP(S) request; resolve the same HTTPS policy used by net.fetch.
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  let first: string
  try { first = (await resolveRules(url.href)).split(';')[0]?.trim() ?? '' }
  catch { throw new Error('PROXY_RESOLUTION_FAILED') }
  if (first.toUpperCase() === 'DIRECT') return ''
  const [kind = '', target = ''] = first.split(/\s+/, 2)
  const proxy = electronProxyRuleUrl(kind, target)
  // Do not silently bypass an unsupported/failed proxy policy with a direct connection.
  if (!proxy) throw new Error('PROXY_RESOLUTION_FAILED')
  return proxy
}

// ProxyAgent may await a proxy constructor after resolving the system policy.
// Fence the final handoff too, before agent-base can open a late connection.
class MobileProxyAgent extends ProxyAgent {
  private closed = false
  override async connect(...args: Parameters<ProxyAgent['connect']>) {
    const agent = await super.connect(...args)
    if (this.closed || args[0].destroyed) {
      if (this.closed) agent.destroy()
      throw new Error('SOCKET_CLOSED')
    }
    return agent
  }
  override destroy() {
    this.closed = true
    super.destroy()
  }
}

export class MobileLinkSockets {
  private agent: ProxyAgent
  private sockets = new Set<WebSocket>()
  private closed = false
  private readonly note: (code: string) => void
  constructor(
    resolveRules: (url: string) => Promise<string> = electronSystemProxyRules,
    diagnostic: (code: string) => void = () => {}
  ) {
    this.note = (code: string) => { try { diagnostic(code) } catch { /* diagnostics never break the socket */ } }
    this.agent = new MobileProxyAgent({
      keepAlive: true,
      getProxyForUrl: async (url, request) => {
        try {
          const proxy = await mobileSocketProxy(url, resolveRules)
          // Proxy resolution can outlive a cancelled WebSocket handshake.
          // Do not let ProxyAgent open a late TCP connection for the dead request.
          if (this.closed || request.destroyed) throw new Error('SOCKET_CLOSED')
          this.note(proxy ? 'WSS_PROXY' : 'WSS_DIRECT')
          return proxy
        } catch {
          if (this.closed || request.destroyed) throw new Error('SOCKET_CLOSED')
          this.note('WSS_PROXY_RESOLUTION_FAILED')
          throw new Error('PROXY_RESOLUTION_FAILED')
        }
      }
    })
  }
  open(url: string, headers: Record<string, string>): Socket {
    if (this.closed) throw new Error('SOCKET_FACTORY_CLOSED')
    relayUrl(url)
    const personal = personalRelay.test(url) && /^Ticket [a-f0-9]{64}$/.test(headers.Authorization ?? '')
    const socket = new WebSocket(url, {
      agent: this.agent, headers: { ...headers, ...kunClientHeaders(url) }, maxPayload: url === 'wss://api-kun-server.com/api/remote/v1/bridge/host' ? 721000 : 262144,
      handshakeTimeout: personal ? 14_000 : 10_000, perMessageDeflate: false
    })
    // RemoteClient removes its onerror callback when fencing an old transport.
    // ws can still emit an asynchronous abort error during a pending handshake.
    socket.on('error', error => {
      // The broker passes only a generic error to the control process. Preserve
      // ws's specific open timeout here without forwarding raw error messages.
      if (personal && !this.closed && error.message === 'Opening handshake has timed out')
        this.note('SOCKET_OPEN_TIMEOUT')
    })
    socket.once('close', () => this.sockets.delete(socket))
    this.sockets.add(socket)
    return socket as unknown as Socket
  }
  dispose() {
    if (this.closed) return
    this.closed = true
    for (const socket of this.sockets) socket.terminate()
    this.sockets.clear()
    this.agent.destroy()
  }
}
