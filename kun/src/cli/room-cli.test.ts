import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRequest } from '../agent-wiring/bridge.js'
import { runRoomCliCommand } from './room-cli.js'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function captureIo(runtimeRequest: RuntimeRequest, extra: { stdin?: AsyncIterable<Buffer | string> } = {}) {
  let out = ''
  let err = ''
  return {
    io: {
      stdout: { write: (text: string) => { out += text } },
      stderr: { write: (text: string) => { err += text } },
      env: {},
      sleep: async () => undefined,
      ...(extra.stdin ? { stdin: extra.stdin } : {}),
      runtimeRequest
    },
    out: () => out,
    err: () => err
  }
}

const ok = (value: unknown) => ({ ok: true, status: 200, body: JSON.stringify(value) })

describe('kun room CLI', () => {
  it('resolves the kun alias for send, look-around, and trigger commands', async () => {
    const calls: Array<{ path: string; method?: string; body?: unknown }> = []
    const req: RuntimeRequest = vi.fn(async (path, method, body) => {
      calls.push({ path, method, body: body ? JSON.parse(body) : undefined })
      if (path === '/v1/agents/chat-entry') return ok({ initialized: true, agentId: 'agent-default-kun', roomId: 'room-kun' })
      if (path === '/v1/rooms/room-kun/messages') return ok({ message: { id: 'msg-1' } })
      if (path === '/v1/rooms/room-kun/direct/look-around') return ok({ requestId: 'patrol-1', messageId: 'msg-2' })
      if (path === '/v1/rooms/room-kun/triggers') return ok({ deduplicated: false, trigger: { id: 'trig-1', requestId: 'req-3' } })
      return { ok: false, status: 404, body: '{"message":"not found"}' }
    })

    const send = captureIo(req)
    expect(await runRoomCliCommand(['send', 'kun', 'hello', 'world', '--request-id', 'r-send'], send.io)).toBe(0)
    expect(send.out()).toContain('Sent to room-kun (message: msg-1)')

    const patrol = captureIo(req)
    expect(await runRoomCliCommand(['look-around', 'kun', '--focus', 'open PRs', '--request-id', 'r-patrol'], patrol.io)).toBe(0)
    expect(patrol.out()).toContain('Look-around queued for room-kun (request: patrol-1)')

    const trig = captureIo(req)
    expect(await runRoomCliCommand([
      'trigger', 'kun', '--source', 'github', '--event', 'pr.opened', '--title', 'PR #7', '--mode', 'look_around', '--request-id', 'r-trig'
    ], trig.io)).toBe(0)
    expect(trig.out()).toContain('Dispatched trigger trig-1')
    expect(calls.find((c) => c.path === '/v1/rooms/room-kun/triggers')?.body).toMatchObject({
      clientRequestId: 'r-trig',
      source: 'github',
      event: 'pr.opened',
      title: 'PR #7',
      mode: 'look_around'
    })
  })

  it('exports and imports SOUL.md and MEMORY.md files via --out / --soul / --memory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-room-cli-'))
    tempDirs.push(dir)
    const req: RuntimeRequest = vi.fn(async (path, method, body) => {
      if (path === '/v1/agents/chat-entry') return ok({ initialized: true, agentId: 'agent-default-kun', roomId: 'room-kun' })
      if (path === '/v1/agents/agent-default-kun/markdown') {
        return ok({ agentId: 'agent-default-kun', memoryCount: 1, soulMarkdown: '# Soul\n', memoryMarkdown: '- [fact] Hi\n' })
      }
      if (path === '/v1/agents/agent-default-kun' && (method ?? 'GET') === 'GET') {
        return ok({ agent: { id: 'agent-default-kun', revision: 4 } })
      }
      if (path === '/v1/agents/agent-default-kun/markdown/import' && method === 'POST') {
        const parsed = JSON.parse(body!) as Record<string, unknown>
        expect(parsed.expectedRevision).toBe(4)
        expect(parsed.soulMarkdown).toBe('Be concise.')
        expect(parsed.memoryMarkdown).toBe('- [fact] Uses vitest\n')
        return ok({ profileUpdated: true, memory: { candidatesCreated: 1, skippedDuplicates: 0, skippedFiltered: 0 } })
      }
      return { ok: false, status: 404, body: '{}' }
    })

    const exp = captureIo(req)
    expect(await runRoomCliCommand(['export', 'kun', '--out', dir], exp.io)).toBe(0)
    expect(await readFile(join(dir, 'SOUL.md'), 'utf8')).toBe('# Soul\n')
    expect(await readFile(join(dir, 'MEMORY.md'), 'utf8')).toBe('- [fact] Hi\n')

    await writeFile(join(dir, 'in-soul.md'), 'Be concise.', 'utf8')
    await writeFile(join(dir, 'in-mem.md'), '- [fact] Uses vitest\n', 'utf8')
    const imp = captureIo(req)
    expect(await runRoomCliCommand(['import', 'kun', '--soul', join(dir, 'in-soul.md'), '--memory', join(dir, 'in-mem.md')], imp.io)).toBe(0)
    expect(imp.out()).toContain('profileUpdated=true, candidatesCreated=1')
  })

  it('returns exit code 2 for unknown subcommands', async () => {
    const c = captureIo(async () => ok({}))
    expect(await runRoomCliCommand(['bogus'], c.io)).toBe(2)
    expect(c.err()).toContain('unknown subcommand: bogus')
  })

  it('supports --flag=value, space aliases, leading dash messages, stdin, and --wait polling', async () => {
    let polls = 0
    const postedBodies: unknown[] = []
    const req: RuntimeRequest = vi.fn(async (path, method, body) => {
      if (path === '/v1/agents/chat-entry') return ok({ initialized: true, agentId: 'agent-default-kun', roomId: 'room-kun' })
      if (path === '/v1/rooms/room-kun/messages' && method === 'POST') {
        postedBodies.push(JSON.parse(body!))
        return ok({ message: { id: 'msg-user' } })
      }
      if (path === '/v1/rooms/room-kun/direct') {
        polls += 1
        return ok({
          active: polls === 1 ? { id: 'req-w', status: 'running' } : undefined,
          requests: [{ id: 'req-w', clientRequestId: 'cli-wait-1', status: polls === 1 ? 'running' : 'completed' }],
          approvals: [],
          userInputs: []
        })
      }
      if (path === '/v1/rooms/room-kun/messages?limit=10') {
        return ok({
          messages: [
            { id: 'msg-reply', authorKind: 'agent', status: 'final', body: 'All checks passed.' },
            { id: 'msg-user', authorKind: 'user', status: 'final', body: 'run checks' }
          ]
        })
      }
      return { ok: false, status: 404, body: '{}' }
    })

    const dashMsg = captureIo(req)
    expect(await runRoomCliCommand(['send', '小 Kun', '- item 1', '--follow-up'], dashMsg.io)).toBe(0)
    expect(postedBodies[0]).toMatchObject({ body: '- item 1 --follow-up' })

    const stdinIo = captureIo(req, { stdin: (async function* () { yield Buffer.from('from stdin\n') })() })
    expect(await runRoomCliCommand(['send', 'kun', '-', '--request-id=cli-wait-1', '--wait'], stdinIo.io)).toBe(0)
    expect(postedBodies[1]).toMatchObject({ body: 'from stdin', clientRequestId: 'cli-wait-1' })
    expect(stdinIo.out().trim()).toBe('All checks passed.')
  })
})
