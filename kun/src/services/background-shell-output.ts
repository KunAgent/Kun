import { mkdir, open, readFile, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { StringDecoder } from 'node:string_decoder'
import { ShellOutputStream } from './background-shell-output-stream.js'
import { createWriteStream, type WriteStream } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { applyPosixMode } from '../security/posix-permissions.js'
import {
  backgroundShellActiveMarkerPath,
  enforceBackgroundShellOutputRetention
} from './background-shell-output-retention.js'

/** Shared per-thread folder for all background shell logs (alongside messages.jsonl). */
export const BACKGROUND_SHELL_OUTPUT_SUBDIR = 'background-shells'
export const DEFAULT_BACKGROUND_SHELL_OUTPUT_SUMMARY_MAX_CHARS = 10_000
export const DEFAULT_BACKGROUND_SHELL_OUTPUT_MAX_BYTES = 10 * 1024 * 1024
export const BACKGROUND_SHELL_OUTPUT_TRUNCATION_NOTICE =
  '\n[background shell output truncated; use output_file for the full log]'
export const BACKGROUND_SHELL_OUTPUT_EXPIRED_NOTICE =
  '[background shell output expired by retention policy]'

export type BackgroundShellOutputPaths = {
  outputDir: string
  outputFilePath: string
}

export type BackgroundShellOutputSummary = {
  summary: string
  truncated: boolean
  totalChars: number
}

export function resolveBackgroundShellOutputDir(dataDir: string, threadId: string): string {
  return join(resolve(dataDir, 'threads', threadId), BACKGROUND_SHELL_OUTPUT_SUBDIR)
}

export function resolveBackgroundShellOutputPaths(
  dataDir: string,
  threadId: string,
  sessionId: string
): BackgroundShellOutputPaths {
  const outputDir = resolveBackgroundShellOutputDir(dataDir, threadId)
  const outputFilePath = resolve(outputDir, `${sessionId}.output`)
  return { outputDir, outputFilePath }
}

export function isBackgroundShellOutputPath(
  absolutePath: string,
  options: { runtimeDataDir?: string; threadId?: string }
): boolean {
  const dataDir = options.runtimeDataDir?.trim()
  if (!dataDir) return false
  const normalized = resolve(absolutePath)
  const threadId = options.threadId?.trim()
  if (threadId) {
    const dir = resolveBackgroundShellOutputDir(dataDir, threadId)
    if (!normalized.startsWith(`${dir}${sep}`) && normalized !== dir) return false
    return normalized.endsWith('.output')
  }
  const threadsRoot = resolve(dataDir, 'threads')
  const rel = relative(threadsRoot, normalized)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false
  const parts = rel.split(sep)
  return parts.length === 3 && parts[1] === BACKGROUND_SHELL_OUTPUT_SUBDIR && parts[2]?.endsWith('.output') === true
}

export function summarizeBackgroundShellOutput(
  fullOutput: string,
  maxChars = DEFAULT_BACKGROUND_SHELL_OUTPUT_SUMMARY_MAX_CHARS
): BackgroundShellOutputSummary {
  const totalChars = countChars(fullOutput)
  if (totalChars <= maxChars) {
    return { summary: fullOutput, truncated: false, totalChars }
  }
  const noticeChars = [...BACKGROUND_SHELL_OUTPUT_TRUNCATION_NOTICE].length
  const bodyBudget = Math.max(1, maxChars - noticeChars)
  const body = [...fullOutput.slice(-2 * bodyBudget)].slice(-bodyBudget).join('')
  return {
    summary: `${body}${BACKGROUND_SHELL_OUTPUT_TRUNCATION_NOTICE}`,
    truncated: true,
    totalChars
  }
}

export async function readBackgroundShellOutputSummary(
  outputFilePath: string,
  maxChars = DEFAULT_BACKGROUND_SHELL_OUTPUT_SUMMARY_MAX_CHARS
): Promise<BackgroundShellOutputSummary> {
  try {
    const full = await readFile(outputFilePath, 'utf-8')
    return summarizeBackgroundShellOutput(full, maxChars)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return {
        summary: BACKGROUND_SHELL_OUTPUT_EXPIRED_NOTICE,
        truncated: true,
        totalChars: 0
      }
    }
    return { summary: '', truncated: false, totalChars: 0 }
  }
}

function countChars(text: string): number {
  let chars = 0
  for (const _char of text) chars++
  return chars
}

export class BackgroundShellOutputWriter {
  private stream: WriteStream | undefined
  private sink?: ShellOutputStream
  private closing?: Promise<void>
  private readonly decoder = new StringDecoder('utf8')
  private tail = ''
  private totalChars = 0
  private bytesWritten = 0
  private storageTruncated = false
  private markerCreated = false

  readonly paths: BackgroundShellOutputPaths

  constructor(
    private readonly dataDir: string,
    threadId: string,
    sessionId: string,
    private readonly maxBytes = DEFAULT_BACKGROUND_SHELL_OUTPUT_MAX_BYTES
  ) {
    this.paths = resolveBackgroundShellOutputPaths(dataDir, threadId, sessionId)
  }

  async open(): Promise<void> {
    await this.ensureOutputDir()
    // Claim the marker first so a concurrent retention scan cannot prune a
    // newly created live file. Never truncate an earlier session on collision.
    const marker = await open(backgroundShellActiveMarkerPath(this.paths.outputFilePath), 'wx', 0o600)
    this.markerCreated = true
    try {
      try {
        await marker.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }))
      } finally {
        await marker.close()
      }
      const stream = createWriteStream(this.paths.outputFilePath, { flags: 'wx', mode: 0o600 })
      this.stream = stream
      this.sink = new ShellOutputStream(stream)
      await once(stream, 'open')
    } catch (error) {
      await this.close().catch(() => undefined)
      throw error
    }
  }

  append(chunk: Buffer | string): Promise<void> | undefined {
    if (this.closing || this.sink?.error) return
    if (!this.sink) {
      throw new Error('background shell output writer is not open')
    }
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    const remaining = Math.max(0, this.maxBytes - this.bytesWritten)
    if (remaining === 0) {
      this.storageTruncated = true
      return
    }
    const written = buffer.subarray(0, remaining)
    this.bytesWritten += written.byteLength
    if (written.byteLength < buffer.byteLength) this.storageTruncated = true
    // Do not reread and expand a multi-MiB log on every live update.
    const text = this.decoder.write(written)
    this.totalChars += countChars(text)
    this.tail = (this.tail + text).slice(-2 * DEFAULT_BACKGROUND_SHELL_OUTPUT_SUMMARY_MAX_CHARS)
    return this.sink.write(written)
  }

  get error(): Error | undefined {
    return this.sink?.error
  }

  close(): Promise<void> {
    return this.closing ??= this.finish()
  }

  private async finish(): Promise<void> {
    try {
      await this.sink?.close()
    } finally {
      this.tail = ''
      if (this.markerCreated) await this.finishRetention()
    }
  }

  async buildReturnFields(
    maxChars = DEFAULT_BACKGROUND_SHELL_OUTPUT_SUMMARY_MAX_CHARS
  ): Promise<BackgroundShellOutputSummary & { output_file: string }> {
    if (this.closing) await this.closing.catch(() => undefined)
    const live = !this.closing && !this.error && maxChars <= DEFAULT_BACKGROUND_SHELL_OUTPUT_SUMMARY_MAX_CHARS
    const summary = live
      ? { ...summarizeBackgroundShellOutput(this.tail, maxChars), totalChars: this.totalChars }
      : await readBackgroundShellOutputSummary(this.paths.outputFilePath, maxChars)
    return {
      ...summary,
      truncated: summary.truncated || this.storageTruncated || Boolean(this.error),
      output_file: this.paths.outputFilePath
    }
  }

  private async ensureOutputDir(): Promise<void> {
    await mkdir(this.paths.outputDir, { recursive: true, mode: 0o700 })
    await applyPosixMode(this.paths.outputDir, 0o700)
  }

  private async finishRetention(): Promise<void> {
    if (this.markerCreated) {
      this.markerCreated = false
      await rm(backgroundShellActiveMarkerPath(this.paths.outputFilePath), { force: true })
    }
    if (!this.stream || this.error) return
    await enforceBackgroundShellOutputRetention(
      this.dataDir,
      this.paths.outputFilePath
    ).catch(() => undefined)
  }
}
