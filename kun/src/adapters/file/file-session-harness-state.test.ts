import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { mergeLatestHarnessSessionState, readLatestHarnessSessionState } from './file-session-harness-state.js'
import type { HarnessSessionStateEvent } from '../../contracts/harness-session-state.js'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const stateEvent = (
  seq: number,
  harnessId: string,
  fields: Partial<HarnessSessionStateEvent> = {}
): HarnessSessionStateEvent => ({
  kind: 'harness_session_state',
  seq,
  timestamp: '2026-12-07T00:00:00.000Z',
  threadId: 'thread',
  turnId: `turn_${seq}`,
  harnessId,
  ...fields
})

describe('readLatestHarnessSessionState', () => {
  it('merges newest-first partial events for the latest harness and stops at harness boundaries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-hss-'))
    dirs.push(dir)
    const path = join(dir, 'events.jsonl')
    const records = [
      stateEvent(1, 'opencode', { commands: [{ name: 'old-opencode' }], currentModeId: 'plan' }),
      stateEvent(2, 'devin', { commands: [{ name: 'compact', description: 'Compact' }, { name: 'context' }] }),
      stateEvent(3, 'devin', { currentModeId: 'smart' }),
      stateEvent(4, 'devin', { child: { runId: 'c1', profile: 'explore', label: 'Sub', parentTurnId: 'turn_3', depth: 1 }, currentModeId: 'ask' } as never),
      stateEvent(5, 'devin', { currentModeId: 'bypass' })
    ]
    await writeFile(path, records.map((r) => JSON.stringify(r)).join('\n') + '\n{"kind":"harness_session_state"', 'utf8')

    const at4 = await readLatestHarnessSessionState(path, 'thread', 4)
    expect(at4?.harnessId).toBe('devin')
    expect(at4?.commands).toEqual([{ name: 'compact', description: 'Compact' }, { name: 'context' }])
    expect(at4?.currentModeId).toBe('smart')

    const at1 = await readLatestHarnessSessionState(path, 'thread', 1)
    expect(at1?.harnessId).toBe('opencode')
    expect(at1?.commands).toEqual([{ name: 'old-opencode' }])
    expect(at1?.currentModeId).toBe('plan')

    const switched = mergeLatestHarnessSessionState([
      stateEvent(1, 'devin', { commands: [{ name: 'compact' }] }),
      stateEvent(2, 'opencode', { currentModeId: 'build' })
    ], 'thread', 5)
    expect(switched?.harnessId).toBe('opencode')
    expect(switched?.commands).toBeUndefined()
    expect(switched?.currentModeId).toBe('build')
  })

  it('returns null when the event file does not exist', async () => {
    expect(await readLatestHarnessSessionState('/does-not-exist/events.jsonl', 'thread', 10)).toBeNull()
  })
})
