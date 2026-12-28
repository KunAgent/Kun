import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import * as yauzl from 'yauzl'
import { sha256 } from './catalog.js'

const maxExpanded = 256 * 1024 * 1024
const unzipGzip = promisify(gunzip)

// Never pass a member path to the filesystem. Only one exact, top-level,
// regular executable is copied; reject links, special files and ambiguous paths.
function member(name: string): string {
  const normalized = name.replace(/^\.\//, '')
  if (!/^[a-zA-Z0-9_][\w.-]*$/.test(normalized) || normalized.includes('..')) throw new Error('Unsafe ACP archive member')
  return normalized
}

async function zipBinary(data: Buffer, command: string): Promise<Buffer> {
  const archive = await yauzl.fromBufferPromise(data, {
    lazyEntries: true, strictFileNames: true, validateEntrySizes: true, autoClose: false
  })
  try {
    if (archive.entryCount > 128) throw new Error('Too many ACP archive members')
    let target: yauzl.Entry | undefined
    for await (const entry of archive.eachEntry()) {
      const type = (entry.externalFileAttributes >>> 16) & 0o170000
      if ((type && type !== 0o100000) || entry.isEncrypted() || !entry.canDecodeFileData()) throw new Error('Invalid ZIP entry')
      if (member(entry.fileName) !== command) continue
      if (target || !entry.uncompressedSize || entry.uncompressedSize > maxExpanded) throw new Error('Invalid ZIP target')
      target = entry
    }
    if (!target) throw new Error('Missing ACP executable')
    const stream = await archive.openReadStreamPromise(target)
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream) {
      size += chunk.length
      if (size > target.uncompressedSize) throw new Error('Oversized ZIP target')
      chunks.push(chunk)
    }
    if (size !== target.uncompressedSize) throw new Error('Incomplete ZIP target')
    return Buffer.concat(chunks)
  } finally { archive.close() }
}

function octal(field: Buffer): number {
  const value = field.toString('latin1').replace(/[\0 ]+$/, '')
  if (!/^[0-7]+$/.test(value)) throw new Error('Invalid tar field')
  return parseInt(value, 8)
}

// Intentionally small tar subset: no PAX/GNU extensions, prefixes or links.
async function tarBinary(data: Buffer, command: string): Promise<Buffer> {
  const tar = await unzipGzip(data, { maxOutputLength: maxExpanded })
  let offset = 0, count = 0
  let target: Buffer | undefined
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) {
      if (!target || !tar.subarray(offset).every(byte => byte === 0)) throw new Error('Invalid tar target')
      return target
    }
    const checksum = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0)
    if (++count > 128 || checksum !== octal(header.subarray(148, 156)) || ![0, 48].includes(header[156]) ||
      header.subarray(345, 500).some(byte => byte !== 0)) throw new Error('Unsafe tar member')
    const name = member(header.toString('latin1', 0, 100).replace(/\0+$/, ''))
    const size = octal(header.subarray(124, 136))
    offset += 512
    if (offset + size > tar.length) throw new Error('Truncated tar member')
    if (name === command) {
      if (target || !size) throw new Error('Invalid tar target')
      target = tar.subarray(offset, offset + size)
    }
    offset += Math.ceil(size / 512) * 512
  }
  throw new Error('Truncated tar archive')
}

export async function installArtifact(dataDir: string, bytes: Buffer, digest: string, zip: boolean, command: string): Promise<string> {
  if (sha256(bytes) !== digest) throw new Error('ACP archive SHA-256 mismatch')
  const name = member(command)
  const binary = await (zip ? zipBinary(bytes, name) : tarBinary(bytes, name))
  const root = join(await realpath(dataDir), 'acp-registry')
  await mkdir(root, { mode: 0o700, recursive: true })
  if (!(await lstat(root)).isDirectory() || await realpath(root) !== root) throw new Error('Unsafe ACP directory')
  // A pending/tested update must never overwrite an active executable.
  const dir = await mkdtemp(join(root, `${digest.slice(0, 16)}-`))
  try {
    const path = join(dir, name.endsWith('.exe') ? 'agent.exe' : 'agent')
    await writeFile(path, binary, { flag: 'wx', mode: 0o700 })
    return path
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}
