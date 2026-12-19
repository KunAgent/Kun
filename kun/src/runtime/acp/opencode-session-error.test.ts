import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { TurnItem } from '../../contracts/items.js'
import { DEVECO_CODE_DEFINITION } from '../../harness/providers/deveco-code.js'
import { makeHarness } from '../../../tests/helpers/acp-runtime-test-support.js'
import {
  extractOpenCodeMessageError,
  readOpenCodeSilentError,
  snapshotOpenCodeMessageBaseline
} from './opencode-session-error.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function createStore() {
  const dir = mkdtempSync(join(tmpdir(), 'opencode-silent-error-'))
  dirs.push(dir)
  const dbDir = join(dir, 'deveco')
  mkdirSync(dbDir, { recursive: true })
  const path = join(dbDir, 'deveco.db')
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE session (id text PRIMARY KEY, parent_id text, title text);
    CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
    CREATE TABLE part (id text PRIMARY KEY, message_id text, session_id text NOT NULL, time_updated integer, data text NOT NULL);`)
  const put = (id: string, data: Record<string, unknown>, session = 'ses_acp') => db
    .prepare('INSERT OR REPLACE INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)')
    .run(id, session, 1, 1, JSON.stringify(data))
  return { dir, path, put, close: () => db.close() }
}

describe('OpenCode / DevEco silent session error detection', () => {
  test('extracts assistant error details and ignores healthy or non-assistant rows', () => {
    expect(extractOpenCodeMessageError({
      id: 'msg_1',
      data: JSON.stringify({
        role: 'assistant',
        error: {
          name: 'UnknownError',
          data: { message: 'The DevEco Code service agreements changed. Review and accept them before retrying your request.' }
        }
      })
    })).toEqual({
      messageId: 'msg_1',
      name: 'UnknownError',
      message: 'The DevEco Code service agreements changed. Review and accept them before retrying your request.'
    })

    expect(extractOpenCodeMessageError({
      id: 'msg_2',
      data: JSON.stringify({ role: 'assistant', error: { name: 'MessageOutputLengthError', data: {} } })
    })).toEqual({
      messageId: 'msg_2',
      name: 'MessageOutputLengthError',
      message: 'MessageOutputLengthError'
    })

    expect(extractOpenCodeMessageError({
      id: 'msg_3',
      data: JSON.stringify({ role: 'assistant', finish: 'stop' })
    })).toBeUndefined()

    expect(extractOpenCodeMessageError({
      id: 'msg_4',
      data: JSON.stringify({ role: 'user', error: { name: 'UnknownError', data: { message: 'ignored' } } })
    })).toBeUndefined()
  })

  test('ignores errors from earlier turns and turns that recovered on a later assistant message', () => {
    const store = createStore()
    store.put('msg_001', {
      role: 'assistant',
      error: { name: 'UnknownError', data: { message: 'old turn error' } }
    })
    const baseline = snapshotOpenCodeMessageBaseline(store.path, 'ses_acp')
    expect(baseline).toBe('msg_001')
    expect(readOpenCodeSilentError(store.path, 'ses_acp', baseline)).toBeUndefined()

    // Current turn had an earlier error then recovered with a healthy final assistant message.
    store.put('msg_002', { role: 'user' })
    store.put('msg_003', { role: 'assistant', error: { name: 'APIError', data: { message: 'transient' } } })
    store.put('msg_004', { role: 'assistant', finish: 'stop' })
    expect(readOpenCodeSilentError(store.path, 'ses_acp', baseline)).toBeUndefined()

    // Next turn's final assistant message failed silently.
    const nextBaseline = snapshotOpenCodeMessageBaseline(store.path, 'ses_acp')
    store.put('msg_005', { role: 'user' })
    store.put('msg_006', {
      role: 'assistant',
      error: { name: 'UnknownError', data: { message: 'The DevEco Code service agreements changed.' } }
    })
    expect(readOpenCodeSilentError(store.path, 'ses_acp', nextBaseline)).toEqual({
      messageId: 'msg_006',
      name: 'UnknownError',
      message: 'The DevEco Code service agreements changed.'
    })
    store.close()
  })

  test('fails a silent DevEco end_turn error, explains agreement consent, and evicts the pooled process before the next turn', async () => {
    const store = createStore()
    store.close()
    const agentScript = join(store.dir, 'fake-deveco-acp.mjs')
    writeFileSync(agentScript, `
      import { createInterface } from 'node:readline'
      import { DatabaseSync } from 'node:sqlite'
      import { existsSync, readFileSync, writeFileSync } from 'node:fs'

      const dbPath = process.env.DEVECO_DB
      const countFile = process.env.FAKE_SPAWN_COUNTER
      const spawnIndex = (existsSync(countFile) ? Number(readFileSync(countFile, 'utf8')) : 0) + 1
      writeFileSync(countFile, String(spawnIndex))

      const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
      let seq = 0
      const rl = createInterface({ input: process.stdin })
      rl.on('line', (line) => {
        if (!line.trim()) return
        const req = JSON.parse(line)
        if (req.method === 'initialize') {
          send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
          return
        }
        if (req.method === 'session/new') {
          send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'ses_deveco_1' } })
          return
        }
        if (req.method === 'session/load') {
          send({ jsonrpc: '2.0', id: req.id, result: {} })
          return
        }
        if (req.method === 'session/prompt') {
          const db = new DatabaseSync(dbPath)
          seq += 1
          const msgId = 'msg_' + String(spawnIndex).padStart(2, '0') + '_' + String(seq).padStart(2, '0')
          if (spawnIndex === 1) {
            // Simulate DevEco Code swallowing an agreement error into SQLite and returning end_turn.
            db.prepare('INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)')
              .run(msgId, req.params.sessionId, 1, 2, JSON.stringify({
                role: 'assistant',
                error: {
                  name: 'UnknownError',
                  data: { message: 'The DevEco Code service agreements changed. Review and accept them before retrying your request.' }
                }
              }))
            db.close()
            send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } })
            return
          }
          db.prepare('INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)')
            .run(msgId, req.params.sessionId, 3, 4, JSON.stringify({ role: 'assistant', finish: 'stop' }))
          db.close()
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: req.params.sessionId,
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello from fresh process' } }
            }
          })
          send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } })
        }
      })
    `)

    const spawnCountFile = join(store.dir, 'spawns.txt')
    const spawnSpy = vi.fn(async (command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv; stdio?: unknown }) =>
      spawn(command, [...args], {
        env: options.env as NodeJS.ProcessEnv,
        stdio: options.stdio as ['pipe', 'pipe', 'pipe']
      })
    )

    const h = await makeHarness('basic-chat.json', {
      definition: {
        ...DEVECO_CODE_DEFINITION,
        acpPermission: { requireMode: false },
        launch: {
          command: process.execPath,
          args: [agentScript],
          env: {
            DEVECO_DB: store.path,
            FAKE_SPAWN_COUNTER: spawnCountFile
          }
        }
      },
      thread: { harnessId: 'deveco-code' },
      turn: { harnessId: 'deveco-code' },
      deps: { spawn: spawnSpy }
    })

    // Turn 1: DevEco returns end_turn after writing the agreement error to SQLite.
    expect(await h.runtime.runTurn('thread_1', 'turn_1', new AbortController().signal)).toBe('failed')
    expect(h.finished).toHaveLength(1)
    expect(h.finished[0]).toMatchObject({ status: 'failed', code: 'agent_error' })
    expect(h.finished[0]?.error).toContain('deveco auth consent')
    expect(spawnSpy).toHaveBeenCalledTimes(1)

    // Turn 2: The poisoned process was evicted, so AcpRuntime spawns a fresh DevEco process and succeeds.
    h.thread.turns.push({
      id: 'turn_2',
      harnessId: 'deveco-code',
      createdAt: '2026-01-01T00:00:05.000Z',
      status: 'running'
    })
    h.items.push({
      id: 'item_turn_2_user',
      threadId: 'thread_1',
      turnId: 'turn_2',
      role: 'user',
      kind: 'user_message',
      status: 'completed',
      createdAt: '2026-01-01T00:00:05.000Z',
      text: 'hi again'
    } as TurnItem)

    expect(await h.runtime.runTurn('thread_1', 'turn_2', new AbortController().signal)).toBe('completed')
    expect(spawnSpy).toHaveBeenCalledTimes(2)
    expect(h.finished[1]).toMatchObject({ status: 'completed' })
    expect(h.deltas.map((entry) => entry.delta).join('')).toContain('hello from fresh process')
  })
})
