import { Worker } from 'node:worker_threads'
import { runtimeFileUrl } from '../runtime/runtime-file-paths.js'
import { redactSecrets } from '../config/secret-redaction.js'

export const names = ['read', 'glob', 'grep', 'ls'] as const
export type Method = typeof names[number]
export type Invoke = (method: Method, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>
let running = 0

function decode(raw: string, max: number): unknown {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > max) throw Error('BUDGET_EXCEEDED')
  const value = JSON.parse(raw)
  let nodes = 0
  function check(x: unknown, depth: number) {
    if (++nodes > 2048 || depth > 12 || (typeof x === 'number' && !Number.isFinite(x))) throw Error('INVALID_MESSAGE')
    if (x && typeof x === 'object') for (const [key, child] of Object.entries(x)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) throw Error('INVALID_MESSAGE')
      check(child, depth + 1)
    }
  }
  check(value, 0)
  return value
}

export function runCodeMode(code: string, methods: readonly Method[], invoke: Invoke, signal: AbortSignal,
  maxBytes = 16384, entry = runtimeFileUrl(import.meta.url, 'codemode/quickjs-worker.js')) {
  const start = Date.now()
  const steps: { tool: Method; bytes: number; durationMs: number; truncated: boolean }[] = []
  let calls = 0, total = 0
  function result(value: unknown, error?: string) {
    const summary = { calls, incomplete: !!error || steps.some(s => s.truncated) }
    return { output: error ? { ok: false, code: error, summary } : { ok: true, value, summary },
      isError: !!error, meta: { codeMode: { durationMs: Date.now() - start, steps: steps.slice() } } }
  }
  return new Promise<ReturnType<typeof result>>(resolve => {
    if (!code.trim() || Buffer.byteLength(code) > 16384 || !methods.length || signal.aborted || running >= 4) {
      return resolve(result(null, 'NOT_AVAILABLE'))
    }
    let worker: Worker
    try {
      worker = new Worker(entry, { workerData: { code, methods }, env: {}, execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 64, stackSizeMb: 4 } })
    } catch { return resolve(result(null, 'RUNTIME_UNAVAILABLE')) }
    running++
    const controller = new AbortController()
    const abort = () => finish(null, 'CANCELLED')
    const timer = setTimeout(() => finish(null, 'TIMEOUT'), 30000)
    signal.addEventListener('abort', abort, { once: true })
    function finish(value: unknown, error?: string) {
      if (controller.signal.aborted) return
      controller.abort()
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      void worker.terminate().finally(() => { running-- })
      resolve(result(value, error))
    }
    worker.on('error', () => finish(null, 'WORKER_EXIT'))
    worker.on('exit', () => finish(null, 'WORKER_EXIT'))
    let chain = Promise.resolve()
    worker.on('message', message => {
      chain = chain.then(async () => {
        if (controller.signal.aborted) return
        if (message.error) return finish(null, message.error)
        if ('json' in message) {
          const value = redactSecrets(decode(message.json, 16384))
          if (Buffer.byteLength(JSON.stringify(result(value).output)) > Math.min(16384, maxBytes)) return finish(null, 'RESULT_TOO_LARGE')
          return finish(value)
        }
        if (message.seq !== calls + 1 || calls >= 20) return finish(null, 'BUDGET_EXCEEDED')
        const { tool, args } = decode(message.text, 4096) as {tool: Method; args: Record<string, unknown>}
        if (!methods.includes(tool) || !args || typeof args !== 'object' || Array.isArray(args)) return finish(null, 'NOT_ALLOWED')
        calls++
        const before = Date.now()
        const data = await invoke(tool, args, controller.signal)
        if (controller.signal.aborted) return
        const text = JSON.stringify(data)
        const bytes = Buffer.byteLength(text)
        total += bytes
        if (bytes > 65536 || total > 524288) return finish(null, 'BUDGET_EXCEEDED')
        steps.push({ tool, bytes, durationMs: Date.now() - before, truncated: (data as {truncated?:boolean}).truncated === true })
        worker.postMessage(text)
      }).catch(() => finish(null, 'READ_OR_PROTOCOL_ERROR'))
    })
  })
}
