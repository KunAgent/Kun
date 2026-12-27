import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { makeHarness, type Harness } from '../../../tests/helpers/acp-runtime-test-support.js'
import { AcpClientHost } from './acp-client-host.js'
import { AcpConnectionPool } from './acp-connection-pool.js'

async function fixture(capability: unknown, readOnly = false) {
  const scenario = JSON.parse(readFileSync(new URL('./__fixtures__/scenarios/basic-chat.json', import.meta.url), 'utf8'))
  scenario.initialize.agentCapabilities.sessionCapabilities = { additionalDirectories: capability }
  const pool = new AcpConnectionPool()
  const host = new AcpClientHost()
  const register = vi.spyOn(host, 'registerContext')
  const h = await makeHarness(scenario, { deps: { clientHost: host, connectionPool: pool },
    turn: { sandboxMode: readOnly ? 'read-only' : 'workspace-write' } })
  const extra = join(dirname(h.workspace), 'second repo')
  mkdirSync(h.workspace)
  mkdirSync(extra)
  Object.assign(h.thread, { additionalWorkspaces: [extra, h.workspace, extra] })
  return { h, pool, register, extra: realpathSync(extra) }
}

function run(h: Harness, n: number) {
  const id = `turn_${n}`
  if (n > 1) {
    h.thread.turns.push({ ...h.thread.turns[0], id })
    h.items.push({ ...h.items[0]!, id: `user_${n}`, turnId: id })
  }
  return h.runtime.runTurn('thread_1', id, new AbortController().signal)
}

it('passes canonical ACP roots on new and load, then starts fresh after removal', async () => {
  const { h, pool, register, extra } = await fixture({})
  try {
    const cwd = realpathSync(h.workspace)
    const params = { cwd, additionalDirectories: [extra] }
    expect(await run(h, 1)).toBe('completed')
    expect(h.requests('session/new')[0]?.params).toMatchObject(params)
    expect(register.mock.calls[0]?.[0]).toMatchObject({ readRoots: [cwd, extra], writeRoots: [cwd, extra] })
    await pool.retireIdlePrefix('', 'no-active-session')
    expect(await run(h, 2)).toBe('completed')
    expect(h.requests('session/load')[0]?.params).toMatchObject(params)
    Object.assign(h.thread, { additionalWorkspaces: [] })
    expect(await run(h, 3)).toBe('completed')
    expect(h.requests('session/load')).toHaveLength(1)
    expect(h.requests('session/new')).toHaveLength(2)
    expect(h.requests('session/new')[1]?.params).not.toHaveProperty('additionalDirectories')
    expect(register.mock.calls.at(-1)?.[0].writeRoots).toEqual([cwd])
  } finally { await pool.dispose() }
})

it.each([null, true, []] as unknown[])('rejects invalid live advertisement %j before creating a session', async (flag) => {
  const { h, pool } = await fixture(flag)
  try {
    expect(await run(h, 1)).toBe('failed')
    expect(h.requests('initialize')).toHaveLength(1)
    expect(h.requests('session/new')).toHaveLength(0)
    expect(h.requests('session/prompt')).toHaveLength(0)
  } finally { await pool.dispose() }
})

it('does not grant mediated writes under read-only mode', async () => {
  const { h, register, pool } = await fixture({}, true)
  try {
    expect(await run(h, 1)).toBe('completed')
    expect(register.mock.calls[0]?.[0].writeRoots).toEqual([])
  } finally { await pool.dispose() }
})
