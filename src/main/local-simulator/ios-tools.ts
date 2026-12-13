import { spawn } from 'node:child_process'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Current } from './backend'

export const ended = 'SIMULATOR_SESSION_ENDED'
export const commandFailed = 'SIMULATOR_COMMAND_FAILED'
export const fail = (code: string): never => { throw new Error(code) }
export const check = (current: Current) => { if (!current()) fail(ended) }
export const errorCode = (error: unknown) => error instanceof Error ? error.message : ''

export interface IosCommand {
  done: Promise<{ stdout: Buffer; stderr: Buffer; ok: boolean }>
  stop(): Promise<void>
}
export type RunIosCommand = (binary: string, args: string[], current: Current, options?: {
  timeout?: number; input?: Buffer; cwd?: string; maxBytes?: number
}) => IosCommand

export const startIosCommand: RunIosCommand = (binary, args, current, options = {}) => {
  check(current)
  const child = spawn(binary, args, { detached: true, shell: false, cwd: options.cwd,
    stdio: [options.input ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
  let closed = false, killed = false, force: ReturnType<typeof setTimeout> | undefined
  const signal = (name: NodeJS.Signals) => {
    if (!child.pid || closed) return
    try { process.kill(-child.pid, name) } catch { /* Owned group already exited. */ }
  }
  const kill = () => {
    if (closed || killed) return
    killed = true
    signal('SIGTERM')
    force = setTimeout(() => signal('SIGKILL'), 750)
    force.unref()
  }
  const done = new Promise<Awaited<IosCommand['done']>>(resolve => {
    const stdout: Buffer[] = [], stderr: Buffer[] = []
    const maxBytes = options.maxBytes ?? 2 * 1024 * 1024
    let outSize = 0, errSize = 0, overflow = false
    child.stdout?.on('data', (bytes: Buffer) => {
      outSize += bytes.length
      if (outSize > maxBytes) { overflow = true; kill() } else stdout.push(bytes)
    })
    child.stderr?.on('data', (bytes: Buffer) => {
      // xcodebuild can be verbose; retain only the last bounded diagnostic window.
      if (bytes.length >= maxBytes) { stderr.splice(0, stderr.length, bytes.subarray(-maxBytes)); errSize = maxBytes; return }
      stderr.push(bytes); errSize += bytes.length
      while (errSize > maxBytes) errSize -= stderr.shift()!.length
    })
    child.once('error', () => { killed = true })
    child.stdin?.on('error', () => kill())
    child.stdin?.end(options.input)
    const timer = setTimeout(kill, options.timeout ?? 10_000)
    const watch = setInterval(() => { if (!current()) kill() }, 50)
    timer.unref(); watch.unref()
    child.once('close', code => {
      closed = true
      clearTimeout(timer); clearTimeout(force); clearInterval(watch)
      resolve({ stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), ok: code === 0 && !killed && !overflow })
    })
  })
  return { done, stop: async () => { kill(); await done } }
}

export async function iosTemp<T>(prefix: string, use: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  try { return await use(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

export async function boundedJson(path: string, maxBytes = 2 * 1024 * 1024): Promise<unknown> {
  const file = await open(path, 'r')
  try {
    const bytes = Buffer.alloc(maxBytes + 1)
    let total = 0
    while (total < bytes.length) {
      const { bytesRead } = await file.read(bytes, total, bytes.length - total, null)
      if (!bytesRead) break
      total += bytesRead
    }
    if (total > maxBytes) fail(commandFailed)
    return JSON.parse(bytes.subarray(0, total).toString('utf8'))
  } finally { await file.close() }
}

export function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}