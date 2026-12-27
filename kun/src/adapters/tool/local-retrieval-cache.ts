import { createHash } from 'node:crypto'
import type { ToolHostContext } from '../../ports/tool-host.js'

// Never use a cache lookup as permission to read. Callers authorize the path,
// enforce their input limits and read the current bytes before reusing work.
export function contentDigest(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function retrievalScope(context: ToolHostContext, root: string): string {
  return contentDigest(JSON.stringify([
    context.workspace, root, context.additionalWorkspaces, context.runtimeDataDir,
    context.threadId, context.turnId, context.roomParticipantAgentId,
    context.modelProviderId, context.actingModelRoute?.providerId, context.actingModelRoute?.accountId,
    context.sandboxMode, context.allowHostReads, context.allowedReadPaths,
    context.fastContext, context.fastContextScopeId
  ]))
}

const MAX_TEXT_BYTES = 512 * 1024
const MAX_ENTRIES = 64
const MAX_WEIGHT = 4 * 1024 * 1024
const linesByFile = new Map<string, { digest: string; lines: readonly string[]; weight: number }>()
let retainedWeight = 0

export function splitSourceLines(buffer: Buffer): string[] {
  return buffer.toString('utf8').replace(/\r\n/g, '\n').split('\n')
}

/** Shared by read paging and grep's local text reader. No pages or matches are cached. */
export function sourceLines(scope: string, path: string, buffer: Buffer, digest?: string): readonly string[] {
  if (buffer.length > MAX_TEXT_BYTES) return splitSourceLines(buffer)
  const key = `${scope}\0${path}`
  const version = digest ?? contentDigest(buffer)
  const entry = linesByFile.get(key)
  if (entry) {
    linesByFile.delete(key)
    if (entry.digest === version) {
      linesByFile.set(key, entry)
      return entry.lines
    }
    retainedWeight -= entry.weight
  }
  const lines = splitSourceLines(buffer)
  // Include per-line overhead: a newline-heavy file can dwarf the input buffer.
  const weight = 2 * (key.length + buffer.length) + 64 * lines.length + 256
  if (weight > MAX_WEIGHT) return lines
  while (linesByFile.size >= MAX_ENTRIES || retainedWeight + weight > MAX_WEIGHT) {
    const oldest = linesByFile.keys().next().value!
    retainedWeight -= linesByFile.get(oldest)!.weight
    linesByFile.delete(oldest)
  }
  retainedWeight += weight
  linesByFile.set(key, { digest: version, lines, weight })
  return lines
}
