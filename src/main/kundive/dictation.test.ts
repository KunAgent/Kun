import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DictationEvent } from '../../shared/kundive'
import { createDictation } from './dictation'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('./helper', () => ({ spawnKundiveHelper: spawn }))
vi.mock('electron', () => ({ systemPreferences: { getMediaAccessStatus: () => 'granted' } }))

function helper() {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null as number | null, kill: vi.fn()
  })
}

function recording() {
  const events: DictationEvent[] = []
  const session = createDictation(() => true, event => events.push(event))
  const child = helper()
  spawn.mockReturnValueOnce(child)
  session.begin(1, 'zh')
  child.stdout.write('{"type":"authorized"}\n{"type":"ready"}\n')
  expect(events.splice(0)).toEqual([{ id: 1, type: 'ready' }])
  return { child, session, events }
}

beforeEach(() => { vi.useFakeTimers(); spawn.mockReset() })
afterEach(() => { vi.useRealTimers() })

it('decodes fragmented UTF-8 and drains the final line between exit and close without signalling an exited process', () => {
  const { child, session, events } = recording()
  const chunk = Buffer.from('{"type":"level","level":0.3}\n{"type":"partial","text":"周"}\n{"type":"final","text":"周报"}\n')
  const split = chunk.indexOf('周') + 1
  child.stdout.write(chunk.subarray(0, split))
  expect(events).toEqual([{ id: 1, type: 'level', level: 0.3 }])
  session.finish(1)
  child.exitCode = 0
  child.emit('exit', 0)
  child.stdout.write(chunk.subarray(split))
  child.emit('close', 0)
  expect(events.slice(1)).toEqual([
    { id: 1, type: 'partial', text: '周' }, { id: 1, type: 'final', text: '周报', finished: true }
  ])
  expect(child.kill).not.toHaveBeenCalled()
  expect(session.active()).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it.each([
  ['invalid JSON', Buffer.from('private diagnostic\n')],
  ['invalid UTF-8', Buffer.concat([Buffer.from('{"type":"final","text":"'), Buffer.from([0xff]), Buffer.from('"}\n')])],
  ['untrusted completion flag', Buffer.from('{"type":"final","text":"private","finished":true}\n')],
  ['oversized transcript', Buffer.from(JSON.stringify({ type: 'partial', text: '中'.repeat(4001) }) + '\n')],
  ['oversized unterminated line', Buffer.alloc(32 * 1024 + 1, 65)]
] as const)('rejects %s, emits only a generic failure and closes both pipes', (_reason, bytes) => {
  const { child, session, events } = recording()
  child.stdout.write(bytes.subarray(0, 10))
  child.stdout.write(bytes.subarray(10))
  expect(events).toEqual([{ id: 1, type: 'error', code: 'failed' }])
  expect(session.active()).toBe(false)
  expect(child.stdin.destroyed && child.stdout.destroyed).toBe(true)
  expect(child.kill).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('expires a stalled finish and isolates the next recognizer from late pipe errors and close events', () => {
  const { child, session, events } = recording()
  session.finish(1)
  vi.advanceTimersByTime(7999)
  expect(events).toEqual([])
  vi.advanceTimersByTime(1)
  expect(events).toEqual([{ id: 1, type: 'error', code: 'unavailable' }])
  expect(child.kill).toHaveBeenCalledOnce()
  const next = helper()
  spawn.mockReturnValueOnce(next)
  session.begin(2, 'zh')
  child.stdin.emit('error', new Error('late EPIPE'))
  child.emit('close', 1)
  expect(session.active()).toBe(true)
  expect(next.kill).not.toHaveBeenCalled()
  next.stdout.emit('error', new Error('private diagnostic'))
  expect(events.slice(1)).toEqual([{ id: 2, type: 'error', code: 'unavailable' }])
  expect(next.kill).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('retires Drive if the continuous input meter stalls, without forwarding speech to one-shot dictation', () => {
  const publish = vi.fn(), drive = vi.fn()
  const microphone = createDictation(() => true, publish)
  const child = helper()
  spawn.mockReturnValueOnce(child)
  microphone.begin(0, 'zh', drive)
  expect(spawn).toHaveBeenCalledWith(['--drive', 'zh'])
  child.stdout.write('{"type":"authorized"}\n{"type":"ready"}\n')
  vi.advanceTimersByTime(4000)
  child.stdout.write('{"type":"level","level":0}\n{"type":"speaking","segment":1}\n')
  vi.advanceTimersByTime(4999)
  expect(microphone.active()).toBe(true)
  expect(drive).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(1)
  expect(drive).toHaveBeenLastCalledWith({ type: 'error', code: 'unavailable' })
  expect(child.kill).toHaveBeenCalledOnce()
  expect(microphone.active()).toBe(false)
  expect(publish).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
