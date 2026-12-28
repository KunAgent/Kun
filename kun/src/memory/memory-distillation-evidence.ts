import { createHash } from 'node:crypto'
import { isAbsolute, relative, sep } from 'node:path'
import type { TurnItem, ToolCallTurnItem, ToolResultTurnItem } from '../contracts/items.js'
import { MEMORY_MAX_SOURCES, type MemorySourceEvidence } from '../contracts/memory.js'
import { isVerificationCommand } from '../process/verification-command.js'

type Receipt = { item: ToolResultTurnItem; index: number; outcome: MemorySourceEvidence['outcome']; output: Record<string, unknown> }
type Invocation = { item: ToolCallTurnItem; index: number }

export function buildTurnMemoryEvidence(input: {
  threadId: string; turnId: string; userText: string; assistantText: string; items: readonly TurnItem[]
}): MemorySourceEvidence[] {
  const result = [
    textSource('user', 'explicit-user', input.userText, input.threadId, input.turnId),
    textSource('inference', 'inferred', input.assistantText, input.threadId, input.turnId)
  ]
  const tools: Receipt[] = []
  const calls = new Map<string, Invocation | null>()
  for (const [index, item] of input.items.entries()) {
    if (item.threadId !== input.threadId || item.turnId !== input.turnId) continue
    if (item.kind === 'tool_result') tools.push({ item, index, outcome: executionOutcome(item), output: executionOutput(item) })
    if (item.kind === 'tool_call') calls.set(item.callId, calls.has(item.callId) ? null : { item, index })
  }
  const failures = tools.filter(receipt => adverse(receipt.outcome))
  // Preserve unresolved failures and pin a complete recovery chain before
  // applying the receipt budget. Prefer recent verified receipts over noise.
  const chain = failures.length && failures.length <= MEMORY_MAX_SOURCES - 4
    ? verifiedRerun(tools, calls, failures) : undefined
  const priority = [...failures, ...(chain ? [chain.change, chain.success] : [])]
  const pinned = new Set(priority)
  const remaining = tools.filter(receipt => !pinned.has(receipt)).reverse()
  const selected = [...priority, ...remaining.filter(receipt => receipt.outcome === 'succeeded'),
    ...remaining.filter(receipt => receipt.outcome !== 'succeeded')].slice(0, MEMORY_MAX_SOURCES - result.length)
  for (const { item, outcome, output } of selected) {
    const serialized = typeof item.output === 'string' ? item.output : JSON.stringify(item.output) ?? ''
    const source = textSource('tool', 'observed', serialized, input.threadId, input.turnId)
    source.id = 'src_' + hash([input.threadId, input.turnId, item.id, source.contentHash].join('\0')).slice(0, 24)
    source.itemId = item.id
    source.receiptId = item.id
    source.locator = `thread:${input.threadId}/turn:${input.turnId}/item:${item.id}`.slice(0, 1024)
    source.outcome = outcome
    if (item === chain?.success.item) source.recovery = {
      failedReceiptIds: failures.map(failure => failure.item.id), changeReceiptId: chain.change.item.id, check: chain.check
    }
    if (item === chain?.change.item) source.excerpt = JSON.stringify({ changedPath: output.relative_path ?? output.path }).slice(0, 512)
    const sha = output.repositorySha ?? output.versionHash ?? output.commitSha
    if (typeof sha === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) source.repositorySha = sha
    const artifacts = [output.logArtifactId, output.artifactId, ...(Array.isArray(output.artifactIds) ? output.artifactIds : [])]
      .filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256)
    if (artifacts.length) source.artifactIds = [...new Set(artifacts)].slice(0, 8)
    result.push(source)
  }
  return result
}

// A narrow host proof, not a claim about root cause or other checks. Calls
// also need to be ordered: a parallel edit/result must not look like a rerun.
function verifiedRerun(tools: readonly Receipt[], calls: ReadonlyMap<string, Invocation | null>, failures: readonly Receipt[]) {
  const lastFailure = failures.at(-1)!
  const { command, cwd, shell } = lastFailure.output
  if (typeof command !== 'string' || command.trim().length > 256 || !/^[\w./:@+ -]+$/u.test(command) ||
    !isVerificationCommand(command) || typeof cwd !== 'string' || !isAbsolute(cwd) || typeof shell !== 'string') return
  if (failures.some(receipt => {
    const code = receipt.output.exit_code
    return receipt.outcome !== 'failed' || typeof code !== 'number' || !Number.isInteger(code) || code <= 0 ||
      receipt.output.cwd !== cwd || receipt.output.shell !== shell || !matchingBashCall(receipt, calls, command)
  })) return
  // A later attempt of the same command may be aborted, partial, or have a
  // different cwd. Do not use an earlier success to stand in for it.
  const lastCall = [...calls.values()].filter(call => call?.item.toolName === 'bash' &&
    call.item.arguments.command === command).at(-1)
  if (!lastCall || lastCall.index <= lastFailure.index) return
  const results = tools.filter(receipt => receipt.item.callId === lastCall.item.callId)
  if (results.length !== 1) return
  const success = results[0]
  if (success.outcome !== 'succeeded' || success.output.exit_code !== 0 || success.output.cwd !== cwd || success.output.shell !== shell ||
      !matchingBashCall(success, calls, command) ||
      tools.some(receipt => receipt.index > lastCall.index && receipt !== success &&
        (receipt.item.toolKind === 'file_change' || receipt.item.toolName === 'bash' && receipt.output.command === command))) return
  const change = tools.find(receipt => {
    const { item, output, index } = receipt
    if (index <= lastFailure.index || index >= lastCall.index || item.status !== 'completed' || item.isError ||
        item.toolKind !== 'file_change' || typeof output.path !== 'string' || !isAbsolute(output.path)) return false
    const invoked = calls.get(item.callId)
    if (!invoked || invoked.item.toolName !== item.toolName || invoked.item.toolKind !== 'file_change' ||
        invoked.index <= lastFailure.index || invoked.index >= index) return false
    const underRoot = relative(cwd, output.path)
    return Boolean(underRoot && underRoot !== '..' && !underRoot.startsWith(`..${sep}`) && !isAbsolute(underRoot) &&
      (item.toolName === 'write' ? output.changed === true : item.toolName === 'edit' &&
        typeof output.first_changed_line === 'number' && output.first_changed_line > 0))
  })
  if (change && new Set([...failures.map(failure => failure.item.id), change.item.id, success.item.id]).size === failures.length + 2) {
    return { success, change, check: command.trim().replace(/ +/gu, ' ') }
  }
}

function matchingBashCall(receipt: Receipt, calls: ReadonlyMap<string, Invocation | null>, command: string) {
  const { item, output, index } = receipt
  const call = calls.get(item.callId)
  return call && call.index < index && item.toolName === 'bash' && item.toolKind === 'command_execution' &&
    call.item.toolName === item.toolName && call.item.toolKind === item.toolKind && call.item.arguments.command === command &&
    call.item.arguments.background !== true && output.command === command && output.session_id === undefined &&
    output.partial !== true && output.timed_out !== true && output.timedOut !== true && output.aborted !== true &&
    (output.status === undefined || output.status === 'completed') ? call : undefined
}

function executionOutput(item: ToolResultTurnItem): Record<string, unknown> {
  return item.output && typeof item.output === 'object' && !Array.isArray(item.output)
    ? item.output as Record<string, unknown> : {}
}
function executionOutcome(item: ToolResultTurnItem): NonNullable<MemorySourceEvidence['outcome']> {
  const output = executionOutput(item)
  if (item.status === 'aborted') return 'aborted'
  if (item.isError || item.status === 'failed') return 'failed'
  const records = item.toolName === 'background_shell' && Array.isArray(output.sessions)
    ? output.sessions.filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === 'object')
    : [output]
  const outcomes = records.map((record) => {
    const exitCode = record.exitCode ?? record.exit_code
    if (record.aborted === true || ['aborted', 'cancelled', 'killed'].includes(String(record.status))) return 'aborted' as const
    if (record.timedOut === true || record.timed_out === true || ['failed', 'timed_out'].includes(String(record.status)) ||
      typeof exitCode === 'number' && exitCode !== 0) return 'failed' as const
    return item.status === 'completed' && item.toolKind === 'command_execution' && record.partial !== true && exitCode === 0 &&
      (record.status === undefined || record.status === 'completed') ? 'succeeded' as const : 'unknown' as const
  })
  if (outcomes.includes('aborted')) return 'aborted'
  if (outcomes.includes('failed')) return 'failed'
  return outcomes.length && outcomes.every((outcome) => outcome === 'succeeded') ? 'succeeded' : 'unknown'
}

function adverse(outcome: MemorySourceEvidence['outcome']): boolean { return outcome === 'failed' || outcome === 'aborted' }

function textSource(kind: 'user' | 'inference' | 'tool', trust: 'explicit-user' | 'inferred' | 'observed',
  text: string, threadId: string, turnId: string): MemorySourceEvidence {
  const contentHash = hash(text)
  return { id: `src_${hash([threadId, turnId, kind, contentHash].join('\0')).slice(0, 24)}`,
    kind, threadId, turnId, ...(text ? { excerpt: text.slice(0, 512) } : {}), contentHash, trust }
}
function hash(text: string): string { return createHash('sha256').update(text, 'utf8').digest('hex') }
