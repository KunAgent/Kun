import { parentPort, workerData } from 'node:worker_threads'
import { QuickJS, Intrinsics, type Deferred } from 'quickjs-wasi'

// Only this trusted bootstrap talks to Node. Never evaluate model source in V8.
const port = parentPort!
const { code, methods } = workerData as { code: string; methods: string[] }
const flags = Intrinsics.JSON | Intrinsics.MAP_SET | Intrinsics.PROMISE | Intrinsics.REGEXP
let remaining = 2000
let deadline = Infinity
function active<T>(fn: () => T): T {
  deadline = performance.now() + remaining
  try { return fn() } finally { remaining = deadline - performance.now() }
}
const create = (intrinsics: number) => QuickJS.create({
  intrinsics, memoryLimit: 64 * 1024 ** 2, interruptHandler: () => performance.now() >= deadline
})
function fail(code: string): never {
  port.postMessage({ error: remaining <= 0 ? 'TIMEOUT' : code })
  process.exit(1)
}
async function run() {
  const compiler = await create(flags | Intrinsics.EVAL)
  const [source, bootstrap] = active(() => [
    compiler.compile(`(async function(kun){"use strict";\n${code}\n})`),
    compiler.compile(`((send) => {
      const {parse,stringify} = JSON
      const sdk = Object.create(null)
      for (const tool of ${JSON.stringify(methods)}) {
        sdk[tool] = async (args = {}) => parse(await send(stringify({ tool, args })))
      }
      Object.freeze(sdk)
      // Reject lossy JSON conversions before crossing the bridge. Capture builtins before user code.
      const {getPrototypeOf, prototype, keys} = Object
      const {isArray} = Array
      const {isFinite} = Number
      return async fn => {
        const value = await fn(sdk)
        try {
          return stringify(value, (_, x) => {
            if (x === null || typeof x === 'string' || typeof x === 'boolean' || isFinite(x)) return x
            if (typeof x !== 'object') throw 0
            if (isArray(x)) {
              if (keys(x).length !== x.length) throw 0
            } else if (getPrototypeOf(x) !== prototype && getPrototypeOf(x) !== null) throw 0
            return x
          })
        } catch { return null }
      }
    })`)
  ])
  compiler.dispose()
  const vm = await create(flags)
  const queue: Deferred[] = []
  let seq = 0
  const send = vm.newFunction('request', s => {
    if (!s?.isString || ++seq > 20) fail('BUDGET_EXCEEDED')
    const text = s.toString()
    if (Buffer.byteLength(text) > 4096) fail('BUDGET_EXCEEDED')
    const deferred = vm.newPromise()
    queue.push(deferred)
    port.postMessage({ seq, text })
    return deferred.handle
  })
  const pump = () => { vm.executePendingJobs() }
  const pending = active(() => {
    const factory = vm.evalBytecode(bootstrap)
    const invoke = vm.callFunction(factory, vm.undefined, send)
    const fn = vm.evalBytecode(source)
    const main = vm.callFunction(invoke, vm.undefined, fn)
    const result = vm.resolvePromise(main)
    pump()
    for (const h of [factory, invoke, fn, main]) h.dispose()
    return result
  })
  port.on('message', (reply: string) => {
    try {
      active(() => {
        const next = queue.shift()
        if (!next) fail('INVALID_MESSAGE')
        const value = vm.newString(reply)
        next.resolve(value)
        value.dispose()
        pump()
      })
    } catch { fail('SCRIPT_ERROR') }
  })
  const result = await pending
  if (queue.length) fail('UNAWAITED_CALL')
  if (!('value' in result)) fail('SCRIPT_ERROR')
  if (!result.value.isString) fail('INVALID_JSON_RESULT')
  const json = result.value.toString()
  if (Buffer.byteLength(json) > 16384) fail('RESULT_TOO_LARGE')
  result.value.dispose()
  send.dispose()
  vm.dispose()
  port.postMessage({ json })
  port.close()
}
run().catch(() => fail('SCRIPT_ERROR'))
