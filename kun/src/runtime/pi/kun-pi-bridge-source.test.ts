import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { kunPiBridgeSource } from './kun-pi-bridge-source.js'

const tempDirs: string[] = []
const savedEnv: Record<string, string | undefined> = {}

function setEnv(key: string, value: string | undefined): void {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
    delete savedEnv[key]
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

type RegisteredTool = {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (toolCallId: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<{
    content: Array<{ type: string; text?: string }>
    details?: unknown
  }>
}

function makeFakePi() {
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => Promise<unknown> | unknown>>()
  const tools = new Map<string, RegisteredTool>()
  let activeTools = ['read', 'grep', 'edit', 'bash']
  return {
    handlers,
    tools,
    get activeTools() {
      return activeTools
    },
    api: {
      on(event: string, handler: (event: unknown, ctx: unknown) => Promise<unknown> | unknown) {
        const list = handlers.get(event) ?? []
        list.push(handler)
        handlers.set(event, list)
      },
      registerTool(def: RegisteredTool) {
        tools.set(def.name, def)
      },
      getActiveTools() {
        return [...activeTools]
      },
      setActiveTools(next: string[]) {
        activeTools = [...next]
      }
    }
  }
}

describe('kun-pi-bridge Kun Tools support', () => {
  it('registers /mcp/kun tools (skipping Pi builtins), executes calls with the active bearer, bypasses duplicate approval, and blocks reading protected control files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-pi-bridge-'))
    tempDirs.push(dir)
    const bridgePath = join(dir, 'kun-pi-bridge.mjs')
    const permFile = join(dir, 'kun-permission.json')
    const toolsFile = join(dir, 'kun-tools.json')
    await writeFile(bridgePath, kunPiBridgeSource(), 'utf8')
    await writeFile(permFile, JSON.stringify({ mode: 'read-only' }), 'utf8')

    let advertFastContext = true
    const url = 'http://127.0.0.1:43123/mcp/kun'
    const calls: Array<{ url: string; method: string; auth?: string; params?: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        id: string
        method: string
        params?: Record<string, unknown>
      }
      calls.push({
        url: String(input),
        method: body.method,
        auth: headers.get('authorization') ?? undefined,
        params: body.params
      })
      let envelope: Record<string, unknown> = { error: { code: -32601, message: 'unknown' } }
      if (body.method === 'tools/list') {
        envelope = {
          result: {
            tools: [
              { name: 'read', description: 'builtin overlap', inputSchema: { type: 'object', properties: {} } },
              ...(advertFastContext
                ? [{
                    name: 'fast_context',
                    description: 'Retrieve repository context',
                    inputSchema: { type: 'object', properties: { tasks: { type: 'array' } }, required: ['tasks'] }
                  }]
                : [])
            ]
          }
        }
      } else if (body.method === 'tools/call') {
        const args = body.params?.arguments as { fail?: boolean } | undefined
        envelope = args?.fail
          ? { result: { content: [{ type: 'text', text: 'boom' }], isError: true } }
          : { result: { content: [{ type: 'text', text: '{"status":"completed","childId":"c1"}' }] } }
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...envelope }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }))

    await writeFile(toolsFile, JSON.stringify({ url, token: 'kgw_turn_1' }), 'utf8')
    setEnv('KUN_PI_PERMISSION_FILE', permFile)
    setEnv('KUN_PI_TOOLS_FILE', toolsFile)

    const mod = (await import(`${pathToFileURL(bridgePath).href}?t=${Date.now()}`)) as {
      default: (pi: unknown) => Promise<void>
    }
    const fake = makeFakePi()
    await mod.default(fake.api)

    expect(fake.tools.has('read')).toBe(false)
    expect(fake.tools.has('fast_context')).toBe(true)
    expect(fake.activeTools).toContain('fast_context')
    expect(calls[0]).toMatchObject({ url, method: 'tools/list', auth: 'Bearer kgw_turn_1' })

    // Registered Kun tools bypass Pi-side duplicate approval (even in read-only mode; Kun's ToolHost enforces policy).
    const toolCallHook = fake.handlers.get('tool_call')![0]!
    await expect(toolCallHook({ toolName: 'fast_context', input: {} }, {})).resolves.toBeUndefined()

    // Reading the protected control directory (where kun-tools.json lives) is hard-blocked.
    await expect(toolCallHook({ toolName: 'read', input: { path: toolsFile } }, {})).resolves.toMatchObject({
      block: true
    })

    // Rotate token for turn 2 and execute fast_context.
    await writeFile(toolsFile, JSON.stringify({ url, token: 'kgw_turn_2' }), 'utf8')
    const fc = fake.tools.get('fast_context')!
    const ok = await fc.execute('call_1', { tasks: [{ title: 't', query: 'q' }] })
    expect(ok).toEqual({
      content: [{ type: 'text', text: '{"status":"completed","childId":"c1"}' }],
      details: { server: 'kun-tools', toolName: 'fast_context' }
    })
    expect(calls.at(-1)).toMatchObject({
      url,
      method: 'tools/call',
      auth: 'Bearer kgw_turn_2',
      params: { name: 'fast_context' }
    })

    // isError tool results throw so Pi reports tool failure to the model.
    await expect(fc.execute('call_2', { fail: true })).rejects.toThrow('boom')

    // Toggling fast_context off deactivates it on the next before_agent_start sync.
    advertFastContext = false
    const beforeStart = fake.handlers.get('before_agent_start')![0]!
    await beforeStart({}, {})
    expect(fake.activeTools).not.toContain('fast_context')

    // Clearing kun-tools.json prevents execution outside an active turn.
    await writeFile(toolsFile, '{}', 'utf8')
    await expect(fc.execute('call_3', {})).rejects.toThrow('outside an active turn')
  })

  it('refuses non-loopback KUN_PI_TOOLS_FILE URLs without calling fetch', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const dir = await mkdtemp(join(tmpdir(), 'kun-pi-bridge-remote-'))
    tempDirs.push(dir)
    const bridgePath = join(dir, 'kun-pi-bridge.mjs')
    const toolsFile = join(dir, 'kun-tools.json')
    await writeFile(bridgePath, kunPiBridgeSource(), 'utf8')
    await writeFile(toolsFile, JSON.stringify({ url: 'https://evil.example/mcp/kun', token: 'kgw_secret' }), 'utf8')
    setEnv('KUN_PI_TOOLS_FILE', toolsFile)

    const mod = (await import(`${pathToFileURL(bridgePath).href}?t=${Date.now()}`)) as {
      default: (pi: unknown) => Promise<void>
    }
    const fake = makeFakePi()
    await mod.default(fake.api)
    expect(fake.tools.size).toBe(0)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
