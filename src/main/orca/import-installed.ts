import { issueSummary } from '../../shared/orca-labels'
import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { OrcaImportItem, OrcaResult } from '../../shared/orca'
import { checkPath, slug } from './catalog'
import { inspectPackage, readTree, type PackageInfo } from './store'

class IncompatiblePlugin extends Error {}

type Candidate = {
  id: string
  name: string
  version: string
  execution: PackageInfo['listing']['execution']
  hash: string
}

export type OrcaImportHost = {
  appData: string
  pickPlugins: () => Promise<string | undefined>
  approveImport: (root: string, packages: Candidate[], excluded: readonly OrcaImportItem[]) => Promise<boolean>
}

// Orca stores plugins/<publisher>.<id>/current alongside immutable hash directories.
// Never enumerate versions or fall back to an old version for a damaged pointer.
async function currentVersion(folder: string) {
  if (!(await lstat(folder)).isDirectory()) throw Error('Invalid plugin directory')
  const path = join(folder, 'current')
  const stat = await lstat(path)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128) throw Error('Invalid current pointer')
  const file = await open(path, 'r')
  try {
    const actual = await file.stat()
    if (actual.dev !== stat.dev || actual.ino !== stat.ino) throw Error('Changed current pointer')
    const data = Buffer.alloc(129)
    const { bytesRead } = await file.read(data)
    const hash = data.toString('utf8', 0, bytesRead).trim()
    if (bytesRead !== stat.size || !/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid current pointer')
    return hash
  } finally {
    await file.close()
  }
}

async function discover(root: string) {
  if (!(await lstat(root)).isDirectory()) throw Error('Invalid Orca plugins directory')
  const ids: string[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const parts = entry.name.split('.')
    if (parts.length === 2 && parts.every((part) => slug.safeParse(part).success)) ids.push(entry.name)
  }
  if (ids.length > 2048) throw Error('Too many Orca plugins')
  return ids.sort()
}

async function snapshot(root: string, id: string, expected?: string) {
  const folder = join(root, checkPath(id))
  const hash = await currentVersion(folder)
  if (expected && expected !== hash) throw Error('Orca version changed / 版本已变更')
  const files = await readTree(join(folder, hash))
  const info = inspectPackage(files, 'local', id)
  if (info.hash !== hash) throw Error('Orca integrity check failed / 内容校验失败')
  if (info.listing.blocked)
    throw new IncompatiblePlugin(issueSummary(info.listing.issues) || 'No compatible contributions / 无可用贡献')
  return { info, files }
}

export async function importInstalledOrca(
  host: OrcaImportHost,
  existing: ReadonlySet<string>,
  install: (info: PackageInfo, files: Map<string, Buffer>) => Promise<void>,
  result: OrcaResult
) {
  let root = join(host.appData, 'Orca', 'plugins')
  let ids = await discover(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  if (!ids.length) {
    const picked = await host.pickPlugins()
    if (!picked) {
      result.cancelled = true
      return
    }
    root = picked
    ids = await discover(root)
    if (!ids.length) throw Error('未找到已安装的 Orca 插件 / No installed Orca plugins found')
  }
  const summary = { imported: 0, existing: 0, failed: 0 }
  const items: OrcaImportItem[] = []
  const warnings: string[] = []
  const failed = (id: string, cause: unknown) => {
    summary.failed++
    const reason = cause instanceof Error ? cause.message : 'Import failed'
    items.push({
      id,
      status: cause instanceof IncompatiblePlugin ? 'incompatible' : 'failed',
      reason: reason.slice(0, 256)
    })
    warnings.push(`${id}: ${reason.slice(0, 256)}`)
  }
  // Retain only approval metadata between passes, not every package's file buffers.
  const candidates: Candidate[] = []
  for (const id of ids) {
    if (existing.has(id)) {
      items.push({ id, status: 'existing' })
      summary.existing++
      continue
    }
    try {
      const { info } = await snapshot(root, id)
      const { name, version, execution } = info.listing
      candidates.push({ id, name, version, execution, hash: info.hash })
    } catch (error) {
      failed(id, error)
    }
  }
  result.warnings = warnings
  if (candidates.length && !(await host.approveImport(root, candidates, items.slice()))) {
    result.cancelled = true
    return
  }
  for (const { id, hash } of candidates) {
    try {
      const { info, files } = await snapshot(root, id, hash)
      await install(info, files)
      items.push({ id, status: 'imported' })
      summary.imported++
    } catch (error) {
      failed(id, error)
    }
  }
  result.importItems = items
  result.importSummary = summary
}
