import type { ChildProcess } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BackgroundShellOutputWriter } from '../../services/background-shell-output.js'
import { ShellOutputStream } from '../../services/background-shell-output-stream.js'
import { enforceBackgroundShellOutputRetention } from '../../services/background-shell-output-retention.js'
import { bashExecute } from './builtin-bash-foreground.js'
import { captureBashStreams } from './builtin-bash-streams.js'
import { startBackgroundBashSession } from './builtin-bash-background.js'
import { bashSessions, writeBashSessionStdin } from './builtin-bash-session-state.js'
import { createShellCommandRunner } from './builtin-shell-utils.js'
import { OutputAccumulator } from './output-accumulator.js'

const mocks = vi.hoisted(() => ({ writer: vi.fn(), space: vi.fn() }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    createWriteStream: (...args: Parameters<typeof fs.createWriteStream>) => mocks.writer(...args) ?? fs.createWriteStream(...args),
    statfsSync: (...args: Parameters<typeof fs.statfsSync>) => mocks.space(...args) ?? fs.statfsSync(...args)
  }
})
let root: string
const limits = { maxBytes: 32, maxLines: 10 }
const failure = (code: string) => Object.assign(new Error(code), { code })
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kun-streams-'))
  for (const key of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(key, root)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  mocks.writer.mockReset()
  mocks.space.mockReset()
  await rm(root, { recursive: true, force: true })
})

function fixture() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null as number | null, signalCode: null
  })
  const runner = createShellCommandRunner()
  runner.spawn = async () => ({ child: child as never, runtime: runner.runtime })
  const run = (signal = new AbortController().signal) => bashExecute('test', root, signal, 5, limits, 1000, undefined, undefined, runner)
  const exit = () => {
    child.exitCode = 0
    child.emit('exit', 0)
    child.stdout.end()
    child.stderr.end()
  }
  return { child, run, exit, runner }
}

it('pauses both pipes until drain and collects queued data even after exit', async () => {
  let release!: () => void
  const chunks: Buffer[] = []
  const sink = new Writable({ highWaterMark: 1, write(chunk, _, next) {
    chunks.push(chunk)
    if (chunks.length === 1) release = next
    else next()
  } })
  mocks.writer.mockReturnValue(sink)
  const { run, child, exit } = fixture()
  const result = run()
  await vi.waitFor(() => expect(child.stdout.listenerCount('data')).toBeGreaterThan(0))
  child.stdout.write('a'.repeat(64))
  const paused = [child.stdout.isPaused(), child.stderr.isPaused()]
  child.stderr.write('tail')
  exit()
  await new Promise(resolve => setTimeout(resolve, 80))
  release()
  const final = await result
  expect(paused).toEqual([true, true])
  expect(Buffer.concat(chunks).toString()).toBe('a'.repeat(64) + 'tail')
  expect(final.output).toMatch(/tail$/)
})

it('cancels a blocked foreground spill without waiting for drain', async () => {
  const sink = new Writable({ highWaterMark: 1, write() { /* deliberately no drain */ } })
  mocks.writer.mockReturnValue(sink)
  const { run, child, exit } = fixture()
  const controller = new AbortController()
  const result = run(controller.signal)
  await vi.waitFor(() => expect(child.stdout.listenerCount('data')).toBeGreaterThan(0))
  child.stdout.write('x'.repeat(64))
  expect(child.stderr.isPaused()).toBe(true)
  exit()
  await tick()
  controller.abort()
  const interrupted = sink.destroyed
  if (!interrupted) sink.destroy()
  await expect(result).rejects.toThrow('command aborted')
  expect(interrupted).toBe(true)
  expect(sink.closed).toBe(true)
})

it('interrupts a stalled drain when the child fails before exit', async () => {
  const sink = new Writable({ highWaterMark: 1, write() { /* deliberately no drain */ } })
  mocks.writer.mockReturnValue(sink)
  const { run, child, exit } = fixture()
  const result = run()
  await vi.waitFor(() => expect(child.stdout.listenerCount('data')).toBeGreaterThan(0))
  child.stderr.write('x'.repeat(64))
  expect(child.stdout.isPaused()).toBe(true)
  child.emit('error', failure('EIO'))
  exit()
  const rejected = expect(result).rejects.toThrow('EIO')
  await tick()
  const interrupted = sink.destroyed
  if (!interrupted) sink.destroy()
  await rejected
  expect(interrupted).toBe(true)
  expect(sink.closed).toBe(true)
})

it('honors cancellation after finish but before asynchronous close and discards the private spill', async () => {
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
  const controller = new AbortController()
  mocks.writer.mockImplementationOnce((...args: Parameters<typeof fs.createWriteStream>) => {
    const stream = fs.createWriteStream(...args)
    stream.once('finish', () => controller.abort())
    return stream
  })
  const { run, child, exit } = fixture()
  const result = run(controller.signal)
  await vi.waitFor(() => expect(child.stdout.listenerCount('data')).toBeGreaterThan(0))
  child.stdout.write('x'.repeat(64))
  exit()
  await expect(result).rejects.toThrow('command aborted')
  expect(await readdir(root)).toEqual([])
})

it('shares one asynchronous background close and keeps the active marker until close', async () => {
  const writer = new BackgroundShellOutputWriter(root, 'thr', 'abcdef03')
  await writer.open()
  const stream = (writer as unknown as { stream: Writable }).stream
  stream.cork()
  writer.append('last bytes')
  const end = stream.end.bind(stream)
  vi.spyOn(stream, 'end').mockImplementationOnce(() => stream)
  const closing = writer.close()
  try {
    expect(writer.close()).toBe(closing)
    expect(await readdir(writer.paths.outputDir)).toContain('abcdef03.output.active.json')
  } finally {
    end()
    await closing
  }
  expect(stream.closed).toBe(true)
  expect(await readdir(writer.paths.outputDir)).toEqual(['abcdef03.output'])
  expect(await readFile(writer.paths.outputFilePath, 'utf8')).toBe('last bytes')
})

it('does not publish a full log when final flush fails', async () => {
  mocks.writer.mockReturnValue(new Writable({ write(_chunk, _, next) { next() }, final(next) { next(failure('ENOSPC')) } }))
  const { run, child, exit } = fixture()
  const result = run()
  await vi.waitFor(() => expect(child.stdout.listenerCount('data')).toBeGreaterThan(0))
  child.stdout.write('z'.repeat(100))
  exit()
  expect(await result).toMatchObject({ fullOutputPath: undefined, output: 'z'.repeat(32), outputError: expect.stringContaining('ENOSPC') })
})

it('contains background log errors before close, and releases the active marker', async () => {
  const writer = new BackgroundShellOutputWriter(root, 'thr', 'abcdef01')
  await writer.open()
  const stream = (writer as unknown as { stream: Writable }).stream
  try {
    expect(() => stream.emit('error', failure('EIO'))).not.toThrow()
    writer.append('not persisted')
    expect((await writer.buildReturnFields()).truncated).toBe(true)
  } finally {
    await Promise.all([writer.close(), writer.close()])
  }
  expect(await readdir(writer.paths.outputDir)).toEqual(['abcdef01.output'])
})

it('does not truncate an existing background file on open failure or cleanup', async () => {
  const writer = new BackgroundShellOutputWriter(root, 'thr', 'abcdef02')
  await mkdir(writer.paths.outputDir, { recursive: true })
  await writeFile(writer.paths.outputFilePath, 'keep')
  try {
    await expect(writer.open()).rejects.toMatchObject({ code: 'EEXIST' })
  } finally {
    await writer.close()
  }
  expect(await readFile(writer.paths.outputFilePath, 'utf8')).toBe('keep')
})

it('bounds queued writes across 500 MiB without writing a large fixture', async () => {
  const chunk = Buffer.alloc(1024 * 1024, 97)
  let bytes = 0
  let peak = 0
  const sink = new Writable({ highWaterMark: chunk.length, write(data, _, next) {
    bytes += data.length
    queueMicrotask(next)
  } })
  const output = new ShellOutputStream(sink)
  const { child, exit } = fixture()
  const onError = vi.fn()
  const finish = captureBashStreams(child as unknown as ChildProcess, data => {
    const drain = output.write(data)
    peak = Math.max(peak, sink.writableLength)
    return drain
  }, onError)
  // Producers only see their own pipe's backpressure, not the sink's drain.
  await Promise.all([child.stdout, child.stderr].map(async pipe => {
    for (let i = 0; i < 250; i++) {
      if (!pipe.write(chunk)) await once(pipe, 'drain')
    }
  }))
  exit()
  await finish()
  await output.close()
  expect(onError).not.toHaveBeenCalled()
  expect(peak).toBeLessThanOrEqual(chunk.length)
  expect(bytes).toBe(500 * 1024 ** 2)
  expect(output.error).toBeUndefined()
  expect(await readdir(root)).toEqual([])
})

it('keeps the background storage budget and reports truncation over 500 MiB', async () => {
  const writer = new BackgroundShellOutputWriter(root, 'thr', 'budget01', 1024)
  await writer.open()
  const chunk = Buffer.alloc(1024 * 1024, 97)
  for (let i = 0; i < 500; i++) await writer.append(chunk)
  await writer.close()
  expect((await stat(writer.paths.outputFilePath)).size).toBe(1024)
  expect(await writer.buildReturnFields()).toMatchObject({ truncated: true, totalChars: 1024 })
})

it('does not leak a second rejection when a retention scan fails', async () => {
  await writeFile(join(root, 'threads'), 'not a directory')
  await expect(enforceBackgroundShellOutputRetention(root)).rejects.toThrow()
  await tick()
})

it('persists the original raw prefix, interleaved bytes and tail with private permissions', async () => {
  const { child, run, exit } = fixture()
  const result = run()
  await vi.waitFor(() => expect(child.stdout.listenerCount('data')).toBeGreaterThan(0))
  const raw = Buffer.from('prefix\n' + '🌱'.repeat(20) + '\n尾巴')
  child.stdout.write(raw.subarray(0, 9))
  child.stderr.write(raw.subarray(9))
  exit()
  const path = (await result).fullOutputPath!
  expect(path).toMatch(/kun-bash-[a-f0-9]{16}\.log$/)
  expect(await readFile(path)).toEqual(raw)
  if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
})

it('drops only its own incomplete file at the disk reserve and keeps counting the tail', async () => {
  await writeFile(join(root, 'kun-bash-deadbeefdeadbeef.log'), 'keep')
  mocks.space.mockReturnValueOnce({ bavail: 512 * 1024 ** 2 + 64, bsize: 1 }).mockReturnValue({ bavail: 0, bsize: 1 })
  const output = new OutputAccumulator({ ...limits, tempFilePrefix: 'kun-bash' })
  await output.append(Buffer.alloc(64, 97))
  await output.append(Buffer.from('tail'))
  output.finish()
  await output.closeTempFile()
  expect(output.snapshot()).toMatchObject({ fullOutputPath: undefined, content: expect.stringMatching(/tail$/), outputError: expect.stringContaining('ENOSPC') })
  expect(await readdir(root)).toEqual(['kun-bash-deadbeefdeadbeef.log'])
})

it('cleans up a push-only spill if execution rejects and preserves it on success', async () => {
  const raw = Buffer.alloc(128, 97)
  const run = (fail: boolean) => bashExecute('test', root, new AbortController().signal, 5, limits, 1000, undefined,
    async (_cmd, _cwd, { onData }) => {
      onData?.(raw)
      if (fail) throw failure('EIO')
      return { exitCode: 0 }
    })
  await expect(run(true)).rejects.toThrow('EIO')
  expect(await readdir(root)).toEqual([])
  expect(await readFile((await run(false)).fullOutputPath!)).toEqual(raw)
})

it.each(['stdout', 'stderr'] as const)('contains foreground %s EIO during exit and late errors', async pipe => {
  const { child, run, exit } = fixture()
  const result = run()
  await vi.waitFor(() => expect(child.stdout.listenerCount('data')).toBeGreaterThan(0))
  child.stdout.write('x'.repeat(256))
  exit()
  child[pipe].emit('error', failure('EIO'))
  await expect(result).rejects.toThrow('EIO')
  expect(() => child[pipe].emit('error', failure('EPIPE'))).not.toThrow()
  expect(await readdir(root)).toEqual([])
})

it('isolates stdin EPIPE and resumes background pipes on a failed write, settling once', async () => {
  const { child, runner, exit } = fixture()
  const settled = vi.fn()
  const { payload } = await startBackgroundBashSession({
    command: 'test', threadId: 'thr', turnId: 'turn', cwd: root, dataDir: root, detached: true,
    signal: new AbortController().signal, timeoutSeconds: 5, outputLimits: limits,
    backgroundLimits: { maxRunningSessions: 4, maxRunningSessionsPerThread: 4, maxTimeoutSeconds: 5 }
  }, { onSessionSettled: settled }, undefined, runner)
  const session = bashSessions.get(payload.session_id!)!
  try {
    child.stdin.emit('error', failure('EPIPE'))
    await expect(writeBashSessionStdin(session.id, 'x', 1)).rejects.toThrow('EPIPE')
    expect(session.status).toBe('running')
    const stream = (session.outputWriter as unknown as { stream: Writable }).stream
    vi.spyOn(stream, 'write').mockReturnValue(false)
    child.stdout.write('partial')
    expect(child.stderr.isPaused()).toBe(true)
    stream.emit('error', failure('ENOSPC'))
    await tick()
    expect(child.stderr.isPaused()).toBe(false)
    child.stderr.write(' tail')
    exit()
    child.emit('close', 0)
    await session.settlement
    expect(settled).toHaveBeenCalledOnce()
    expect(settled.mock.calls[0][0]).toMatchObject({ output: 'partial tail', outputTruncated: true, error: expect.stringContaining('ENOSPC') })
    expect(() => child.stdout.emit('error', failure('EIO'))).not.toThrow()
    expect(session.finalized).toBe(true)
  } finally {
    if (session.status === 'running') exit()
    await session.settlement
    bashSessions.delete(session.id)
  }
})
