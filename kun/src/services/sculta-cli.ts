import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnOwnedProcess, stopOwnedProcess } from '../process/owned-process.js'
import { checkScultaSource, SCULTA_FORMATS, type ScultaFormat, type ScultaReport } from '../shared/design-sculta.js'

// Exact files from the optional, unmodified sculta-3d@0.5.0 CLI. Never resolve a
// command from PATH, the workspace, package scripts or an agent-supplied location.
export const SCULTA_FILES = {
  'package.json': 2671, 'bin/sculta.mjs': 20996, 'bin/blend-bridge.mjs': 2602,
  'lib/index.mjs': 1338, 'lib/edge.mjs': 27322, 'wasm/sculta.wasm': 2957827
}
const CLI_HASH = '1f129cb5559d9facd7c42a4ceeac74bc1b092c45efd7cf3131c5ecd968eecdea'
const MAX_OUTPUT = 32 * 1024 * 1024
const MAX_LOG = 1024 * 1024
const TIMEOUT = 15_000
export type ScultaOutput = Exclude<ScultaFormat, 'sculta'>
export class ScultaError extends Error {
  constructor(readonly code: 'missing' | 'invalid' | 'failed', message: string) { super(message) }
}

async function readBounded(path: string, limit: number): Promise<Buffer<ArrayBuffer>> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !stat.size || stat.size > limit) throw new ScultaError('failed', 'Invalid or oversized Sculta file.')
    const data = Buffer.alloc(stat.size)
    if ((await file.read(data, 0, stat.size, 0)).bytesRead !== stat.size) throw new Error('Incomplete Sculta file.')
    return data
  } finally { await file.close() }
}

export async function verifiedScultaFiles(directory: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>()
  const digest = createHash('sha256')
  try {
    for (const [path, length] of Object.entries(SCULTA_FILES)) {
      const bytes = await readBounded(join(directory, path), length)
      if (bytes.length !== length) throw new Error('Incorrect length')
      digest.update(bytes)
      files.set(path, bytes)
    }
    if (digest.digest('hex') !== CLI_HASH) throw new Error('Incorrect digest')
    return files
  } catch {
    throw new ScultaError('missing', 'Enable or repair the local Sculta engine in Kun Design.')
  }
}

function invalid(detail: string): never { throw new ScultaError('invalid', detail.slice(0, 1000)) }

export function scultaReport(stdout: string, stderr: string): ScultaReport {
  let result
  try { result = JSON.parse(stdout) } catch { throw new ScultaError('failed', 'Sculta stopped. Check the geometry or reduce its complexity.') }
  if (!result?.ok) invalid(typeof result?.error === 'string' ? result.error : 'Sculta could not build this part.')
  if (result.boolean_approximate) invalid('Approximate boolean. Adjust the cutters and intersections.')
  const unit = /\bunit=(mm|cm|m|um|in|ft)\b/.exec(String(result.text).split('\n', 1)[0])?.[1]
  const entries = Object.entries(result.parts ?? {})
  if (!unit || !entries.length || entries.length > 500) invalid('Expected 1–500 named Sculta parts and a supported unit.')
  let triangles = 0
  const parts = entries.map(([name, value]) => {
    const part = value as Record<string, unknown>
    const { size, tris, genus } = part
    if (!Array.isArray(size) || size.length !== 3 || !size.every(n => Number.isFinite(n) && n >= 0) ||
        typeof tris !== 'number' || !Number.isSafeInteger(tris) || tris <= 0 || (triangles += tris) > 1_000_000 ||
        part.nan_verts !== 0) invalid(`Invalid or overly complex part: ${name}.`)
    return {
      name: name.slice(0, 128), size: size as [number, number, number], triangles: tris,
      watertight: part.watertight === true && part.consistent_winding === true && part.non_manifold_edges === 0 &&
        part.non_manifold_verts === 0 && part.degenerate_faces === 0 && part.boundary_edges === 0,
      genus: typeof genus === 'number' && Number.isInteger(genus) ? genus : 0
    }
  })
  const warnings: string[] = Array.isArray(result.warnings) ? result.warnings.filter((s: unknown) => typeof s === 'string') : []
  for (const line of stderr.split('\n')) if (line.startsWith('NOTE:')) warnings.push(line)
  return { unit, parts, warnings: warnings.slice(0, 8).map(s => s.slice(0, 400)) }
}

// Binary STL has no unit metadata. Slicers interpret its coordinates as mm.
export function stlInMillimetres(bytes: Buffer, unit: string): void {
  const scale = new Map([['mm', 1], ['cm', 10], ['m', 1000], ['um', 0.001], ['in', 25.4], ['ft', 304.8]]).get(unit)
  if (!scale || bytes.length < 134 || 84 + bytes.readUInt32LE(80) * 50 !== bytes.length) invalid('Invalid binary STL.')
  for (let facet = 84; facet < bytes.length; facet += 50) {
    // Leave the facet normal and attribute word intact.
    for (let i = facet + 12; i < facet + 48; i += 4) {
      const mm = Math.fround(bytes.readFloatLE(i) * scale)
      if (!Number.isFinite(mm)) invalid('Invalid STL coordinate.')
      bytes.writeFloatLE(mm, i)
    }
  }
}

async function evaluate(cli: string, output: string, source: string, signal?: AbortSignal): Promise<ScultaReport> {
  signal?.throwIfAborted()
  const child = await spawnOwnedProcess(process.execPath, [
    '--permission', `--allow-fs-read=${cli}`, `--allow-fs-write=${output}`,
    '--max-old-space-size=192', '--wasm-max-mem-pages=4096', join(cli, 'bin/sculta.mjs'),
    'eval', '--unit', 'mm', '--strict', '--json', '--scene', '--out', output
  ], {
    cwd: dirname(output), stdio: 'pipe', shell: false, windowsHide: true,
    env: { ELECTRON_RUN_AS_NODE: '1', ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) }
  })
  const out: Buffer[] = [], err: Buffer[] = []
  let count = 0
  let failure: ScultaError | undefined
  const stop = (message: string) => {
    if (failure) return
    failure = new ScultaError('failed', message)
    void stopOwnedProcess(child, { graceMs: 0 }).catch(() => child.kill('SIGKILL'))
  }
  const collect = (target: Buffer[]) => (chunk: Buffer) => {
    if ((count += chunk.length) > MAX_LOG) stop('Sculta diagnostics exceeded 1 MiB.')
    else target.push(chunk)
  }
  const abort = () => stop('Sculta build cancelled.')
  const timer = setTimeout(() => stop('Sculta exceeded 15 seconds. Reduce the model complexity.'), TIMEOUT)
  try {
    const exit = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    child.stdout!.on('data', collect(out))
    child.stderr!.on('data', collect(err))
    child.stdin!.on('error', () => { /* An early CLI exit is handled below. */ })
    child.stdin!.end(source)
    const code = await exit
    if (failure) throw failure
    const report = scultaReport(Buffer.concat(out).toString(), Buffer.concat(err).toString())
    if (code !== 0) throw new ScultaError('failed', 'Sculta did not complete the export.')
    return report
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

// Cap concurrent WASM instances across canvas thumbnails. Never collect an
// unbounded backlog of source strings from workspace-authored pages.
let running = 0
const waiting: Array<() => void> = []
export async function runSculta(directory: string, source: string, format: ScultaOutput, signal?: AbortSignal) {
  checkScultaSource(source)
  if (!SCULTA_FORMATS.includes(format) || String(format) === 'sculta') invalid('Unsupported Sculta output.')
  if (waiting.length >= 32) throw new ScultaError('failed', 'Too many pending models. Retry shortly.')
  if (running >= 2) await new Promise<void>(resolve => waiting.push(resolve))
  else running++
  let work: string | undefined
  try {
    signal?.throwIfAborted()
    const files = await verifiedScultaFiles(directory)
    work = await mkdtemp(join(await realpath(tmpdir()), 'kun-sculta-'))
    const cli = join(work, 'cli')
    // Execute only the checked bytes, not a mutable package tree (or symlinks).
    for (const [path, bytes] of files) {
      const target = join(cli, path)
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      await writeFile(target, bytes, { flag: 'wx', mode: 0o600 })
    }
    const output = join(work, `model.${format}`)
    const report = await evaluate(cli, output, source, signal)
    const bytes = await readBounded(output, MAX_OUTPUT)
    if (format === 'stl') stlInMillimetres(bytes, report.unit)
    if (format !== 'glb' && report.parts.some(p => !p.watertight)) invalid('Repair non-manifold or open parts before manufacturing export.')
    return { bytes: bytes.buffer, report }
  } finally {
    if (work) await rm(work, { recursive: true, force: true }).catch(() => undefined)
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}
