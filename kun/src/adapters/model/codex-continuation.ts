import { createHash, type Hash } from 'node:crypto'

type Item = Record<string, unknown>
const digestJson = (json: string) => createHash('sha256').update(json).digest('hex')
const digest = (value: unknown) => digestJson(JSON.stringify(value))
const record = (v: unknown): v is Item => !!v && typeof v === 'object' && !Array.isArray(v)
const only = (item: Item, keys: string[]) => Object.keys(item).every(key => keys.includes(key))

type CompletedOutput = { id: string; length: number; prefix: string; calls: string[] }
export type Continuation = {
  settings: string
  inputLength: number
  inputPrefix: string
  output?: CompletedOutput
}

export function supportsCodexInput(body: Item): boolean {
  return Array.isArray(body.input) && body.store === false && body.stream === true &&
    body.previous_response_id === undefined && body.conversation === undefined
}

// Compare the actual Responses input, after image eviction, argument repair,
// history hygiene and all provider-specific projection. Keep hashes only.
// Each item contributes a fixed-length digest, so boundaries are unambiguous.
export function inspectCodexInput(body: Item, scope: string, previous?: Continuation) {
  const { input, stream: _stream, ...settings } = body
  if (!supportsCodexInput(body) || !Array.isArray(input)) return
  // Count the exact full HTTP JSON during prefix verification. A delta need
  // not build a second, potentially multi-megabyte history string just for
  // diagnostics and admission. The order of top-level keys does not affect size.
  const envelope = JSON.stringify({ ...settings, stream: true, input: [] })
  let fullBytes = Buffer.byteLength(envelope) + Math.max(0, input.length - 1)
  const key = createHash('sha256').update(scope).update('\0').update(envelope).digest('hex')
  const hash = createHash('sha256')
  const prior = previous?.output
  let sameInput = false
  let matched = false
  for (let i = 0; i < input.length; i++) {
    const json = JSON.stringify(input[i])
    fullBytes += Buffer.byteLength(json)
    hash.update(digestJson(json))
    if (previous && i + 1 === previous.inputLength) sameInput = hash.copy().digest('hex') === previous.inputPrefix
    if (prior && i + 1 === prior.length) matched = hash.copy().digest('hex') === prior.prefix
  }
  const reason = !previous ? 'first' : previous.settings !== key ? 'settings_changed'
    : !sameInput ? 'history_changed'
    : !prior || !matched || prior.length >= input.length ? 'output_changed'
    : !matchesCalls(prior.calls, input.slice(prior.length)) ? 'calls_changed' : 'append'
  const delta = prior && reason === 'append'
    ? JSON.stringify({ type: 'response.create', ...settings, previous_response_id: prior.id,
        input: input.slice(prior.length) })
    : undefined
  return {
    reason, delta, fullBytes,
    full: () => JSON.stringify({ type: 'response.create', ...settings, input }),
    baseline: { settings: key, inputLength: input.length, inputPrefix: hash.copy().digest('hex') },
    output: new CodexOutput(hash, key, input.length)
  }
}

function matchesCalls(calls: string[], suffix: unknown[]): boolean {
  const pending = new Set(calls)
  if (pending.size !== calls.length) return false
  for (const item of suffix) {
    if (!record(item)) return false
    if (item.type === 'function_call_output') {
      if (typeof item.call_id !== 'string' || !pending.delete(item.call_id)) return false
    } else if (item.type === 'function_call') return false
  }
  return pending.size === 0
}

type Output = { hash: string; call?: string }

// Mirror only the lossless forms produced by messagesToResponsesInput.
// Server-assigned wrapper IDs on calls/messages are transport metadata.
// Reasoning IDs, tool arguments (including whitespace), order and text must
// match exactly. Unknown fields, phases, citations or images force full input.
function projectedOutput(value: unknown): Output | undefined {
  if (!record(value)) return
  if (value.status !== undefined && value.status !== 'completed') return
  if (value.type === 'function_call' &&
      only(value, ['id', 'type', 'name', 'call_id', 'arguments', 'status']) &&
      typeof value.call_id === 'string' && value.call_id && typeof value.name === 'string' &&
      typeof value.arguments === 'string') {
    return { call: value.call_id, hash: digest({
      type: 'function_call', call_id: value.call_id, name: value.name,
      arguments: value.arguments, status: 'completed'
    }) }
  }
  if (value.type === 'reasoning' && typeof value.encrypted_content === 'string' && value.encrypted_content &&
      only(value, ['type', 'id', 'summary', 'content', 'encrypted_content', 'status'])) {
    const { id, summary, content, encrypted_content, status } = value
    return { hash: digest({ type: 'reasoning', id, summary, content, encrypted_content, status }) }
  }
  if (value.type === 'message' && value.role === 'assistant' &&
      only(value, ['id', 'type', 'role', 'status', 'content']) &&
      Array.isArray(value.content) && value.content.length === 1) {
    const part: unknown = value.content[0]
    if (record(part) && only(part, ['type', 'text', 'annotations', 'logprobs']) &&
        part.type === 'output_text' && typeof part.text === 'string' &&
        [part.annotations, part.logprobs].every(v => v === undefined || (Array.isArray(v) && !v.length))) {
      return { hash: digest({ role: 'assistant', content: part.text }) }
    }
  }
  return undefined
}

/** Some streams supply output only through ordered output_item.done events. */
class CodexOutput {
  private readonly done: Output[] = []
  private invalid = false
  private highestIndex = -1
  private id?: string

  constructor(private input: Hash, private settings: string, private length: number) {}

  accept(event: Item): Continuation | undefined {
    if (this.invalid) return
    const response = record(event.response) ? event.response : undefined
    const id = response?.id ?? event.response_id
    if (id !== undefined) {
      if (typeof id !== 'string' || !id || id.length > 512 || (this.id && this.id !== id)) {
        this.invalid = true
        return
      }
      this.id = id
    }
    if (event.output_index !== undefined) {
      if (typeof event.output_index !== 'number' || !Number.isSafeInteger(event.output_index) || event.output_index < 0) {
        this.invalid = true
        return
      }
      this.highestIndex = Math.max(this.highestIndex, event.output_index)
    }
    if (event.type === 'response.output_item.done') {
      const item = projectedOutput(event.item)
      if (!item || event.output_index !== this.done.length || this.done.length >= 512) this.invalid = true
      else this.done.push(item)
      return
    }
    if (event.type !== 'response.completed' || !response || !this.id ||
        (response.status !== undefined && response.status !== 'completed') || response.error) return
    const raw = response.output
    if (raw !== undefined && !Array.isArray(raw)) return
    const items: Array<Output | undefined> = raw?.length ? raw.map(projectedOutput) : this.done
    if (!items.length || items.length > 512 || this.highestIndex >= items.length ||
        (this.done.length && items.length !== this.done.length)) return
    const hash = this.input.copy()
    const calls: string[] = []
    for (const [i, item] of items.entries()) {
      if (!item || (this.done[i] && this.done[i].hash !== item.hash)) return
      hash.update(item.hash)
      if (item.call) calls.push(item.call)
    }
    return {
      settings: this.settings, inputLength: this.length, inputPrefix: this.input.copy().digest('hex'),
      output: { id: this.id, length: this.length + items.length, prefix: hash.digest('hex'), calls }
    }
  }
}
