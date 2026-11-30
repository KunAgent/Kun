import { EventEmitter } from 'node:events'
import hostProcess from 'node:process'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeDesktopInput } from './native-input'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn, execFile: vi.fn() }))
vi.mock('node:fs', () => ({ existsSync: () => true }))
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '/test' },
  screen: { getAllDisplays: () => [] }
}))
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

it.each([
  { operation: 'setupLease', limit: 15_000 },
  { operation: 'lease', limit: 6_000 }
] as const)('sends whole milliseconds within the remaining deadline for Windows $operation', async ({ operation, limit }) => {
  vi.stubGlobal('process', Object.create(hostProcess, { platform: { value: 'win32' }, arch: { value: 'x64' } }))
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null
  })
  const durations: number[] = []
  child.stdin.on('data', chunk => {
    const command = JSON.parse(chunk.toString())
    if (command.operation === operation) durations.push(command.remainingMs)
    child.stdout.write(JSON.stringify({ id: command.id, ok: true }) + '\n')
  })
  child.stdin.once('finish', () => child.emit('exit', 0))
  spawn.mockReturnValue(child)

  const input = new NativeDesktopInput(vi.fn())
  await input.start(1, 42, '1:2')
  try {
    for (const remaining of [limit + 0.5, limit - 0.01, 42.99, 1, 0.75, -1, NaN, Infinity]) {
      await input[operation](remaining)
    }
    expect(durations).toEqual([limit, limit - 1, 42, 1, 0, 0, 0, 0])
  } finally { await input.stop() }
})
