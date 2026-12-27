import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnOwnedProcess, stopOwnedProcess } from '../../../kun/src/process/owned-process.js'
import { validateDesign3dScene, type Design3dScene } from '../../shared/design-3d'
import type { BlenderPreview } from '../../shared/design-blender'
import { findBlender, inspectBlenderInstallation, type BlenderInstallation } from './blender-installation'
import { BLENDER_RENDER_SCRIPT } from './blender-script'

const MiB = 1024 * 1024
const TIMEOUT = 90_000
const MAX_JOBS = 8
const CACHE_BYTES = 48 * MiB

type Output = { png: Buffer<ArrayBuffer>; blend: Buffer<ArrayBuffer>; engine: string }
type Failure = { ok: false; code: 'missing' | 'busy' | 'failed' }
type Result = { ok: true; data: Output } | Failure

async function readOutput(path: string, limit: number): Promise<Buffer<ArrayBuffer>> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await file.stat()
    if (!info.isFile() || info.nlink !== 1 || info.size < 32 || info.size > limit) throw new Error('Invalid render output')
    const buffer = Buffer.alloc(info.size)
    if ((await file.read(buffer, 0, info.size, 0)).bytesRead !== info.size) throw new Error('Incomplete render output')
    return buffer
  } finally { await file.close() }
}

async function render(installation: BlenderInstallation, json: string): Promise<Output> {
  const dir = await mkdtemp(join(tmpdir(), 'kun-blender-'))
  try {
    await writeFile(join(dir, 'scene.json'), json, { flag: 'wx', mode: 0o600 })
    await writeFile(join(dir, 'render.py'), BLENDER_RENDER_SCRIPT, { flag: 'wx', mode: 0o600 })
    const child = await spawnOwnedProcess(installation.binary, [
      '--background', '--factory-startup', '--disable-autoexec', '--offline-mode',
      '--threads', '4', '--python-exit-code', '72', '--python', join(dir, 'render.py')
    ], {
      cwd: dir, stdio: 'ignore', shell: false, windowsHide: true,
      env: {
        HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, BLENDER_USER_RESOURCES: dir,
        ...(process.platform === 'win32' ? {
          SystemRoot: process.env.SystemRoot, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir
        } : {})
      },
      beforeLaunch: async () => {
        const checked = await inspectBlenderInstallation(installation.binary, Boolean(process.env.KUN_BLENDER_BINARY))
        if (!checked || checked.binary !== installation.binary || checked.version !== installation.version) throw new Error('Installation changed')
      }
    })
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      void stopOwnedProcess(child, { graceMs: 0 }).catch(() => child.kill('SIGKILL'))
    }, TIMEOUT)
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', resolve)
      })
      if (expired || code !== 0) throw new Error('Render stopped')
    } finally { clearTimeout(timer) }
    const png = await readOutput(join(dir, 'presentation.png'), 4 * MiB)
    const blend = await readOutput(join(dir, 'presentation.blend'), 32 * MiB)
    if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || png.readUInt32BE(16) !== 960 ||
        png.readUInt32BE(20) !== 720 || png.subarray(-8).toString('hex') !== '49454e44ae426082' ||
        blend.subarray(0, 7).toString() !== 'BLENDER') throw new Error('Invalid render')
    return { png, blend, engine: installation.engine }
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }) }
}

// One CPU job at a time. Canvas, library, remounts and export share the same
// in-flight result and a small session-only cache. No files in the project.
const cache = new Map<string, Output>()
let used = 0
const pending = new Map<string, Promise<Result>>()
let tail = Promise.resolve()
function retain(key: string, output: Output): void {
  used += output.png.length + output.blend.length
  cache.set(key, output)
  for (const [id, entry] of cache) {
    if (used <= CACHE_BYTES && cache.size <= 16) break
    cache.delete(id)
    used -= entry.png.length + entry.blend.length
  }
}

export async function buildBlender(input: Design3dScene): Promise<Result> {
  const scene = validateDesign3dScene(input)
  if (!scene.blender) throw new Error('Expected a Blender presentation')
  const installation = await findBlender()
  if (!installation) return { ok: false, code: 'missing' }
  const json = JSON.stringify(scene)
  const key = createHash('sha256').update(JSON.stringify(installation)).update(json).digest('hex')
  const data = cache.get(key)
  if (data) return { ok: true, data }
  const job = pending.get(key)
  if (job) return job
  if (pending.size >= MAX_JOBS) return { ok: false, code: 'busy' }
  const next = tail.then(async (): Promise<Result> => {
    try {
      const output = await render(installation, json)
      retain(key, output)
      return { ok: true, data: output }
    } catch {
      return { ok: false, code: 'failed' }
    } finally { pending.delete(key) }
  })
  pending.set(key, next)
  tail = next.then(() => undefined)
  return next
}

export async function previewBlender(scene: Design3dScene): Promise<BlenderPreview> {
  const result = await buildBlender(scene)
  if (!result.ok) return result
  return { ok: true, engine: result.data.engine, image: `data:image/png;base64,${result.data.png.toString('base64')}` }
}
