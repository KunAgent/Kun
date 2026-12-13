import { beforeEach, describe, expect, it, vi } from 'vitest'
import { XcodeSimulatorBackend } from './adapter'

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }))
vi.mock('node:child_process', () => ({ execFile, spawn: vi.fn() }))

const udid = '4C58782A-1055-48FC-910C-3A12AE320426'
const uuid = '86A00347-9231-48CB-BB0C-0493BA039132'
const display = JSON.stringify({ data: { result: { activeScreen: { width: 375, height: 667, id: 1, uuid } } } })
const timeout = JSON.stringify({ error: { message: 'Display info read timed out' } })
const tap = { kind: 'tap', x: 0.5, y: 0.45 } as const
const backend = new XcodeSimulatorBackend(() => { throw new Error('unexpected frame') })
beforeEach(() => {
  execFile.mockReset()
  vi.spyOn(backend, 'executable').mockResolvedValue('/sdk/axe')
})

function reply(stdout: string, failed = false) {
  execFile.mockImplementationOnce((_binary, _args, _options, callback) => {
    callback(failed ? new Error('command failed') : null, stdout)
  })
}

describe('AXe simulator gestures', () => {
  it('retries only the timed-out display read, then targets that screen in logical points', async () => {
    reply(timeout, true)
    reply(display)
    reply('{}')
    await backend.input(udid, tap, () => true)
    const query = ['--output', 'json', 'displays', '--udid', udid]
    expect(execFile.mock.calls.map(([, args]) => args)).toEqual([query, query, [
      '--output', 'json', 'tap', '-x', '188', '-y', '300', '--input-mode', 'selected',
      '--screen-id', '1', '--screen-uuid', uuid, '--udid', udid
    ]])
  })

  it('limits display retries and never sends input after a failed lookup', async () => {
    reply(timeout, true)
    reply(timeout, true)
    await expect(backend.input(udid, tap, () => true)).rejects.toThrow('SIMULATOR_COMMAND_FAILED')
    expect(execFile.mock.calls.map(([, args]) => args[2])).toEqual(['displays', 'displays'])
  })

  it('does not retry an input which might already have been delivered', async () => {
    reply(display)
    reply(timeout, true)
    await expect(backend.input(udid, tap, () => true)).rejects.toThrow('SIMULATOR_COMMAND_FAILED')
    expect(execFile.mock.calls.map(([, args]) => args[2])).toEqual(['displays', 'tap'])
  })

  it('stops before the retry if ownership changed after the display request', async () => {
    let live = true
    execFile.mockImplementationOnce((_binary, _args, _options, callback) => {
      callback(new Error('failed'), timeout)
      live = false
    })
    await expect(backend.input(udid, tap, () => live)).rejects.toThrow('SIMULATOR_AUTHORITY_CHANGED')
    expect(execFile).toHaveBeenCalledOnce()
  })
})
