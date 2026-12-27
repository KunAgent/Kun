import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { atomicWriteFile } from '../atomic-json-file'
import { checkPath, maxPackageBytes, orcaContentHash } from './catalog'
import { parseOrcaManifest } from './manifest'
import { parseOrcaTheme } from '../../shared/orca-theme'
import type { OrcaTier } from '../../shared/orca'

const record = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,64}\.[a-z0-9-]{1,64}$/),
  tier: z.enum(['official', 'community', 'local']),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  sourcePath: z.string().max(4096).optional(),
  previous: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  grants: z.array(z.string().max(128)).max(64).optional(),
  enabled: z.boolean()
})
export type InstalledRecord = z.infer<typeof record>

export async function readTree(root: string, importing = false) {
  const files = new Map<string, Buffer>()
  let bytes = 0,
    count = 0
  async function visit(folder: string, prefix: string) {
    const dir = await lstat(folder)
    if (!dir.isDirectory() || dir.isSymbolicLink()) throw Error('Not an Orca directory')
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (importing && (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.DS_Store')) continue
      if (++count > 2000) throw Error('Too many Orca files')
      const path = checkPath(prefix + entry.name)
      const file = join(folder, entry.name)
      if (entry.isDirectory()) {
        await visit(file, path + '/')
        continue
      }
      if (!entry.isFile()) throw Error('Links and special files are not supported')
      const stat = await lstat(file)
      if (!stat.isFile() || stat.nlink !== 1 || (bytes += stat.size) > maxPackageBytes)
        throw Error('Invalid or oversized Orca file')
      const handle = await open(file, 'r')
      try {
        const data = Buffer.alloc(stat.size + 1)
        const actual = await handle.stat()
        if (actual.dev !== stat.dev || actual.ino !== stat.ino) throw Error('Orca file changed')
        let offset = 0
        while (offset < data.length) {
          const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
          if (!bytesRead) break
          offset += bytesRead
        }
        if (offset !== stat.size) throw Error('Orca file changed')
        files.set(path, data.subarray(0, offset))
      } finally {
        await handle.close()
      }
    }
  }
  await visit(root, '')
  return files
}

export function inspectPackage(files: Map<string, Buffer>, tier: OrcaTier, id?: string) {
  const hash = orcaContentHash(files)
  const manifest = parseOrcaManifest(files, tier, id)
  const theme = parseOrcaTheme(manifest.contributes, (path) => {
    const data = files.get(checkPath(path))
    if (!data || data.length > 1024 * 1024) throw Error('Invalid theme resource')
    return data.toString()
  })
  return { ...manifest, hash, theme }
}
export type PackageInfo = ReturnType<typeof inspectPackage>

export class OrcaStore {
  constructor(readonly base: string) {}
  private registry() {
    return join(this.base, 'installed.json')
  }
  async records(): Promise<InstalledRecord[]> {
    try {
      const rows = z
        .array(record)
        .max(2048)
        .parse(JSON.parse(await readFile(this.registry(), 'utf8')))
      if (new Set(rows.map((r) => r.id)).size !== rows.length) throw Error('Duplicate Orca registrations')
      return rows
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
  async save(rows: InstalledRecord[]) {
    await atomicWriteFile(this.registry(), JSON.stringify(z.array(record).max(2048).parse(rows)))
  }
  root(row: InstalledRecord) {
    const { tier, id, hash } = record.parse(row)
    const key = createHash('sha256').update(`${tier}:${id}:${hash}`).digest('hex')
    return join(this.base, 'packages', key)
  }
  async verify(row: InstalledRecord) {
    const files = await readTree(this.root(row))
    if (orcaContentHash(files) !== row.hash) throw Error('Orca integrity check failed / 插件内容已变更，禁止运行')
    return files
  }
  async publish(row: InstalledRecord, files: Map<string, Buffer>) {
    const target = this.root(row)
    const staging = join(dirname(target), `.stage-${randomUUID()}`)
    await mkdir(staging, { recursive: true, mode: 0o700 })
    try {
      for (const [path, buffer] of files) {
        const file = join(staging, checkPath(path))
        await mkdir(dirname(file), { recursive: true, mode: 0o700 })
        await writeFile(file, buffer, { flag: 'wx', mode: 0o600 })
      }
      if (orcaContentHash(await readTree(staging)) !== row.hash) throw Error('Orca staging mismatch')
      try {
        await rename(staging, target)
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        await this.verify(row)
      }
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }
  async remove(row: InstalledRecord) {
    await rm(this.root(row), { recursive: true, force: true })
  }
  dataPath(row: InstalledRecord) {
    return join(this.base, 'data', `${this.root(row).split(/[\\/]/).pop()}.json`)
  }
}
