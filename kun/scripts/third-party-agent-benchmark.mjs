// From kun/: node scripts/third-party-agent-benchmark.mjs
// Synthetic in-process measurements only: no agent, credentials, or user data.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { PassThrough } from 'node:stream'
import { runnerImport } from 'vite'

const load = async path => (await runnerImport(`./src/${path}.ts`, { configFile: false })).module
const { JsonlTransport } = await load('session/jsonl-transport')
const { AcpJsonRpc } = await load('runtime/acp/acp-jsonrpc')
const { AcpDraftEmitter } = await load('runtime/acp/acp-turn-emitter')
const { SdkAssistantDeltaEventCoalescer } = await load('runtime/agent-sdk/agent-sdk-runtime-stream')
const { makeAssistantTextItem } = await load('domain/item')

const warmup = 3
const samples = 11
const chunkBytes = 8192
const text = '文'.repeat(349525)
const frame = Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: 'note', params: { text } }) + '\n')

async function measure(run) {
  const times = []
  for (let i = 0; i < warmup + samples; i++) {
    const elapsed = await run()
    if (i >= warmup) times.push(elapsed)
  }
  times.sort((a, b) => a - b)
  return { median_ms: +times[Math.floor(samples / 2)].toFixed(3), max_ms: +times.at(-1).toFixed(3) }
}

async function parseFrame(acp) {
  const stdout = new PassThrough()
  let received
  let count = 0
  const accept = value => { received = value.text; count++ }
  if (acp) {
    new AcpJsonRpc({ stdout, stdin: new PassThrough() }).onNotification('note', accept)
  } else {
    const reader = new JsonlTransport({ stdout, exit: new Promise(() => {}) })
    reader.onFrame(value => accept(value.params))
  }
  try {
    return await measure(() => {
      count = 0
      const start = performance.now()
      for (let j = 0; j < frame.length; j += chunkBytes) stdout.write(frame.subarray(j, j + chunkBytes))
      const elapsed = performance.now() - start
      assert.equal(count, 1)
      assert.equal(received, text)
      return elapsed
    })
  } finally {
    stdout.end()
  }
}

async function firstDelta(sdk) {
  const item = makeAssistantTextItem({ id: 'text', threadId: 't', turnId: 'turn', text: '你好', status: 'running' })
  // Production timers are unref'ed: hold the process open and fail if no write arrives.
  const { promise, resolve, reject } = Promise.withResolvers()
  const timeout = setTimeout(() => reject(new Error('First delta not delivered')), 5000)
  const writes = []
  const record = async (delta, offset) => {
    resolve(performance.now())
    writes.push([delta, offset])
  }
  const sink = sdk
    ? new SdkAssistantDeltaEventCoalescer(event => record(event.text, event.textOffset))
    : new AcpDraftEmitter({ turns: { applyAssistantDelta: (_thread, _item, delta, offset) => record(delta, offset) } },
      't', 'turn', { coalesceDeltas: true })
  try {
    const start = performance.now()
    if (sdk) await sink.append({ kind: 'assistant_text_delta', itemId: item.id, text: item.text, textOffset: 0 })
    else await sink.emit({ kind: 'assistant_text_delta', itemId: item.id, item, deltaOffset: 0 })
    const elapsed = (await promise) - start
    await sink.flush()
    assert.deepEqual(writes, [['你好', 0]])
    return elapsed
  } finally {
    clearTimeout(timeout)
    sink.dispose()
  }
}

console.log(JSON.stringify({
  node: process.version, platform: process.platform, arch: process.arch, warmup, samples,
  frameBytes: frame.length, chunkBytes,
  jsonl: await parseFrame(false), acp: await parseFrame(true),
  nativeOrAcpFirstDelta: await measure(() => firstDelta(false)),
  agentSdkFirstDelta: await measure(() => firstDelta(true))
}, null, 2))
