import { createHash } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'
import { basename } from 'node:path'
import { atomicWriteFile } from './atomic-write.js'

const SCAN_CHUNK_BYTES = 64 * 1024
const EVIDENCE_SAMPLE_BYTES = 16 * 1024

export type SessionTailRepairResult = {
  repaired: boolean
  truncatedBytes: number
  appendedNewline: boolean
}

/**
 * Complete a valid final session record that lost only its JSONL newline. Other
 * unterminated bytes are crash tails and must be preserved as evidence then
 * removed before a later append can concatenate them with a valid record.
 */
export async function repairIncompleteSessionTail(input: {
  path: string
  evidencePath: string
}, isRecord: (value: unknown) => boolean): Promise<SessionTailRepairResult> {
  let handle: FileHandle
  try {
    handle = await open(input.path, 'r+')
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') {
      return { repaired: false, truncatedBytes: 0, appendedNewline: false }
    }
    throw error
  }
  try {
    const info = await handle.stat()
    if (info.size === 0) return { repaired: false, truncatedBytes: 0, appendedNewline: false }
    const assertUnchanged = async () => {
      const current = await handle.stat()
      if (current.size !== info.size || current.mtimeMs !== info.mtimeMs) {
        throw new Error('JSONL changed during tail repair')
      }
    }
    const finalByte = Buffer.allocUnsafe(1)
    if ((await handle.read(finalByte, 0, 1, info.size - 1)).bytesRead !== 1) {
      throw new Error('Incomplete JSONL tail read')
    }
    if (finalByte[0] === 0x0a) return { repaired: false, truncatedBytes: 0, appendedNewline: false }

    let cursor = info.size
    let truncateAt = 0
    while (cursor > 0) {
      const start = Math.max(0, cursor - SCAN_CHUNK_BYTES)
      const chunk = Buffer.allocUnsafe(cursor - start)
      if ((await handle.read(chunk, 0, chunk.length, start)).bytesRead !== chunk.length) {
        throw new Error('Incomplete JSONL tail read')
      }
      const newline = chunk.lastIndexOf(0x0a)
      if (newline >= 0) {
        truncateAt = start + newline + 1
        break
      }
      cursor = start
    }

    const tailLength = info.size - truncateAt
    const tail = Buffer.alloc(tailLength)
    if ((await handle.read(tail, 0, tail.length, truncateAt)).bytesRead !== tail.length) {
      throw new Error('Incomplete JSONL tail read')
    }
    let value: unknown
    try {
      value = JSON.parse(tail.toString('utf8'))
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
    if (isRecord(value)) {
      // Never quarantine a valid record because its newline or sync failed.
      await assertUnchanged()
      const { bytesWritten } = await handle.write(Buffer.from('\n'), 0, 1, info.size)
      if (bytesWritten !== 1) throw new Error('Incomplete JSONL newline write')
      await handle.sync()
      return { repaired: true, truncatedBytes: 0, appendedNewline: true }
    }

    const sampleLength = Math.min(tailLength, EVIDENCE_SAMPLE_BYTES)
    const sample = tail.subarray(0, sampleLength)
    // Keep every torn record, including bytes beyond the diagnostic sample.
    // Publish the evidence durably before changing the source. A full disk
    // leaves the original in place for the next recovery attempt.
    const digest = createHash('sha256').update(tail).digest('hex')
    const backupPath = `${input.evidencePath}.${digest}.partial`
    const durable = { durable: true, allowDirectWriteFallback: false }
    await atomicWriteFile(backupPath, tail, durable)
    await atomicWriteFile(input.evidencePath, `${JSON.stringify({
      backupFile: basename(backupPath),
      repairedAt: new Date().toISOString(),
      truncatedBytes: tailLength,
      sha256: createHash('sha256').update(sample).digest('hex'),
      sampleBase64: sample.toString('base64'),
      sampleTruncated: tailLength > sampleLength
    })}\n`, durable)
    await assertUnchanged()
    await handle.truncate(truncateAt)
    await handle.sync()
    return { repaired: true, truncatedBytes: tailLength, appendedNewline: false }
  } finally {
    await handle.close()
  }
}
