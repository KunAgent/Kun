import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpCapabilityConfig } from '../../contracts/capabilities.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { buildMcpToolProviders, type McpClientLike, type McpToolDescriptor } from './mcp-tool-provider.js'
import { DeferredMcpClient } from './mcp-deferred-client.js'

const dirs: string[] = []
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }) })

const lookup: McpToolDescriptor = { name: 'lookup', description: 'Look something up', inputSchema: { type: 'object', properties: {} } }
const context: ToolHostContext = {
  threadId: 'thread_test', turnId: 'turn_test', workspace: '/workspace', approvalPolicy: 'auto',
  abortSignal: new AbortController().signal, awaitApproval: vi.fn()
}
const stdioConfig = (command = 'node') => McpCapabilityConfig.parse({
  enabled: true,
  servers: { docs: { enabled: true, transport: 'stdio', command, args: ['server.js'], timeoutMs: 1_000, trustScope: 'user' } },
  search: { enabled: false }
})

function mockClient(callTool: McpClientLike['callTool'] = vi.fn(async () => ({ ok: true }))): McpClientLike {
  return { listTools: vi.fn(async () => ({ tools: [lookup] })), callTool, close: vi.fn(async () => undefined) }
}

async function cachePath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kun-mcp-catalog-')); dirs.push(dir)
  return join(dir, 'mcp-catalog-cache.json')
}

const findTool = (build: Awaited<ReturnType<typeof buildMcpToolProviders>>) =>
  build.providers.flatMap((provider) => provider.tools).find((tool) => tool.name === 'mcp_docs_lookup')

describe('deferred stdio MCP connects', () => {
  it('advertises cached tools without spawning the server and connects on the first call', async () => {
    const path = await cachePath()
    const first = vi.fn(async () => mockClient())
    const eager = await buildMcpToolProviders(stdioConfig(), { clientFactory: first, catalogCachePath: path })
    expect(first).toHaveBeenCalledTimes(1)
    await eager.close()
    await vi.waitFor(async () => {
      expect(JSON.parse(await readFile(path, 'utf8')).servers.docs.tools).toEqual([lookup])
    }, { timeout: 3_000 })

    const callTool = vi.fn(async () => ({ rows: [1] }))
    const second = vi.fn(async () => mockClient(callTool))
    const deferred = await buildMcpToolProviders(stdioConfig(), { clientFactory: second, catalogCachePath: path })
    expect(second).not.toHaveBeenCalled()
    expect(deferred.connectedServers).toBe(1)
    const tool = findTool(deferred)
    expect(tool).toBeDefined()
    await expect(tool!.execute({ toolId: 'mcp_docs_lookup', arguments: {} }, context))
      .resolves.toMatchObject({ output: { result: { rows: [1] } } })
    expect(second).toHaveBeenCalledTimes(1)
    expect(callTool).toHaveBeenCalledTimes(1)
    await deferred.close()
  })

  it('connects eagerly again when the server launch changes', async () => {
    const path = await cachePath()
    await (await buildMcpToolProviders(stdioConfig('node'), { clientFactory: async () => mockClient(), catalogCachePath: path })).close()
    await vi.waitFor(async () => { await readFile(path, 'utf8') }, { timeout: 3_000 })
    const changed = vi.fn(async () => mockClient())
    await (await buildMcpToolProviders(stdioConfig('bun'), { clientFactory: changed, catalogCachePath: path })).close()
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('reports a failed deferred spawn as a plain error the next call can retry', async () => {
    const path = await cachePath()
    await (await buildMcpToolProviders(stdioConfig(), { clientFactory: async () => mockClient(), catalogCachePath: path })).close()
    await vi.waitFor(async () => { await readFile(path, 'utf8') }, { timeout: 3_000 })
    let attempts = 0
    const factory = vi.fn(async () => {
      attempts += 1
      if (attempts === 1) throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
      return mockClient(vi.fn(async () => ({ ok: true })))
    })
    const deferred = await buildMcpToolProviders(stdioConfig(), { clientFactory: factory, catalogCachePath: path })
    const tool = findTool(deferred)!
    const failed = await tool.execute({ toolId: 'mcp_docs_lookup', arguments: {} }, context).catch((error: unknown) => error)
    expect(String((failed as Error)?.message ?? failed)).not.toMatch(/status unknown/i)
    await expect(tool.execute({ toolId: 'mcp_docs_lookup', arguments: {} }, context))
      .resolves.toMatchObject({ output: { result: { ok: true } } })
    await deferred.close()
  })

  it('disconnects an idle stdio client and reconnects transparently on the next call', async () => {
    vi.useFakeTimers()
    try {
      const firstClose = vi.fn(async () => undefined)
      const secondClose = vi.fn(async () => undefined)
      const firstCall = vi.fn(async () => ({ turn: 1 }))
      const secondCall = vi.fn(async () => ({ turn: 2 }))
      const clients: McpClientLike[] = [
        { listTools: vi.fn(async () => ({ tools: [lookup] })), callTool: firstCall, close: firstClose },
        { listTools: vi.fn(async () => ({ tools: [lookup] })), callTool: secondCall, close: secondClose }
      ]
      let index = 0
      const connect = vi.fn(async () => clients[index++]!)
      const client = new DeferredMcpClient(connect, [lookup], () => undefined, { idleDisconnectMs: 1_000 })

      await expect(client.callTool({ name: 'lookup', arguments: {} })).resolves.toEqual({ turn: 1 })
      expect(client.connected).toBe(true)
      expect(connect).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(1_000)
      expect(firstClose).toHaveBeenCalledTimes(1)
      expect(client.connected).toBe(false)

      // Cached tool listing still answers without respawning the subprocess.
      await expect(client.listTools()).resolves.toEqual({ tools: [lookup] })
      expect(connect).toHaveBeenCalledTimes(1)

      // Next tool call reconnects transparently.
      await expect(client.callTool({ name: 'lookup', arguments: {} })).resolves.toEqual({ turn: 2 })
      expect(connect).toHaveBeenCalledTimes(2)
      expect(secondCall).toHaveBeenCalledTimes(1)

      await client.close()
      expect(secondClose).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not trigger lifecycle error or close diagnostics on intentional idle disconnect, while still reporting unexpected crashes', async () => {
    vi.useFakeTimers()
    try {
      type TestClient = McpClientLike & {
        emitClose: () => void
        emitError: (error: Error) => void
      }
      const makeClient = (turn: number): TestClient => {
        let handlers: Parameters<NonNullable<McpClientLike['setLifecycleHandlers']>>[0] = {}
        const client: TestClient = {
          listTools: vi.fn(async () => ({ tools: [lookup] })),
          callTool: vi.fn(async () => ({ turn })),
          setLifecycleHandlers: (next) => { handlers = next },
          // Simulate SDK stdio transport firing onClose when close() tears down the child.
          close: vi.fn(async () => { handlers.onClose?.() }),
          emitClose: () => { handlers.onClose?.() },
          emitError: (error) => { handlers.onError?.(error) }
        }
        return client
      }

      const first = makeClient(1)
      const second = makeClient(2)
      const pool = [first, second]
      let index = 0
      const connect = vi.fn(async () => pool[index++]!)
      const onClose = vi.fn()
      const onError = vi.fn()

      const deferred = new DeferredMcpClient(connect, [lookup], () => undefined, { idleDisconnectMs: 1_000 })
      deferred.setLifecycleHandlers({ onClose, onError })

      await expect(deferred.callTool({ name: 'lookup', arguments: {} })).resolves.toEqual({ turn: 1 })
      await vi.advanceTimersByTimeAsync(1_000)

      expect(first.close).toHaveBeenCalledTimes(1)
      expect(deferred.connected).toBe(false)
      expect(onClose).not.toHaveBeenCalled()
      expect(onError).not.toHaveBeenCalled()

      // Even a late transport event from the idle-closed child is ignored.
      first.emitClose()
      first.emitError(new Error('late EOF'))
      expect(onClose).not.toHaveBeenCalled()
      expect(onError).not.toHaveBeenCalled()

      // After reconnecting, an unexpected transport crash still notifies the outer lifecycle handler.
      await expect(deferred.callTool({ name: 'lookup', arguments: {} })).resolves.toEqual({ turn: 2 })
      expect(deferred.connected).toBe(true)
      second.emitError(new Error('broken pipe'))
      second.emitClose()
      expect(onError).toHaveBeenCalledTimes(1)
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(deferred.connected).toBe(false)

      await deferred.close()
    } finally {
      vi.useRealTimers()
    }
  })
})
