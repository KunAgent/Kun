import { createHash } from 'node:crypto'
import { open, lstat, readdir, readlink } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { demand, git, isOid, missing, nul } from './reclaim-git-identity.js'

export type Entry = { mode: string; oid: string }
export type FileMap = Map<string, Entry>
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
export const hashValues = (...values: unknown[]) => digest(JSON.stringify(values))
export const ordered = <T>(map: ReadonlyMap<string, T>) => [...map].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
export const treeDigest = (map: FileMap) => hashValues(ordered(map))
export const equalsEntry = (a: Entry | undefined, b: Entry | undefined) => a?.mode === b?.mode && a?.oid === b?.oid
export const differences = (a: FileMap, b: FileMap) => [...new Set([...a.keys(), ...b.keys()])].filter((name) => !equalsEntry(a.get(name), b.get(name))).sort()

export function validateName(name: string): void {
  demand(name.length <= 4096 && !/[\\\0]/.test(name) && name.split('/').every((part) =>
    part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git'), 'unsafe Git pathname')
}

export async function readMap(cwd: string, signal: AbortSignal | undefined, tree?: string): Promise<FileMap> {
  if (tree) demand(isOid(tree), 'invalid tree revision')
  const args = tree ? ['ls-tree', '-r', '-z', tree] : ['ls-files', '-z', '-v', '--stage']
  const entries: FileMap = new Map()
  for (const row of nul((await git(cwd, args, { signal })).bytes)) {
    const tab = row.indexOf('\t')
    demand(tab > 0, 'invalid index/tree row')
    const metadata = row.slice(0, tab).split(' ')
    const name = row.slice(tab + 1)
    validateName(name)
    if (!tree) demand(metadata[0] === 'H' && metadata[3] === '0', 'conflicted, hidden or sparse Git index entry')
    const [mode, oid] = tree ? [metadata[0], metadata[2]] : [metadata[1], metadata[2]]
    demand(mode === '100644' || mode === '100755' || mode === '120000', 'submodule or unsupported Git entry')
    demand(isOid(oid) && !entries.has(name), 'ambiguous Git index/tree entry')
    entries.set(name, { mode, oid })
  }
  return entries
}

export async function trustedLeaf(root: string, name: string): Promise<string | undefined> {
  validateName(name)
  const parts = name.split('/')
  let path = root
  for (let i = 0; i < parts.length; i++) {
    path = join(path, parts[i]!)
    const info = await lstat(path).catch((error: unknown) => {
      if (missing(error)) return undefined
      throw error
    })
    if (!info) return undefined
    if (i !== parts.length - 1) demand(info.isDirectory(), 'Git path has a non-directory ancestor')
  }
  return path
}

export async function physicalEntry(path: string, oidLength: number, signal?: AbortSignal): Promise<Entry> {
  signal?.throwIfAborted()
  const info = await lstat(path, { bigint: true })
  const hash = createHash(oidLength === 64 ? 'sha256' : 'sha1')
  if (info.isSymbolicLink()) {
    const bytes = await readlink(path, { encoding: 'buffer' })
    return { mode: '120000', oid: hash.update(`blob ${bytes.length}\0`).update(bytes).digest('hex') }
  }
  demand(info.isFile(), 'unsupported worktree file type')
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const before = await handle.stat({ bigint: true })
    demand(before.isFile() && before.ino === info.ino && before.dev === info.dev && before.size <= 128n * 1024n * 1024n, 'worktree file changed or exceeds verification limit')
    hash.update(`blob ${before.size}\0`)
    let bytes = 0n
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      signal?.throwIfAborted()
      bytes += BigInt(chunk.length)
      demand(bytes <= before.size, 'file changed during verification')
      hash.update(chunk)
    }
    const after = await lstat(path, { bigint: true })
    demand(bytes === before.size && after.dev === before.dev && after.ino === before.ino && after.ctimeNs === before.ctimeNs && after.mtimeNs === before.mtimeNs && after.mode === before.mode, 'file changed during verification')
    return { mode: before.mode & 0o100n ? '100755' : '100644', oid: hash.digest('hex') }
  } finally { await handle.close() }
}

export async function walkCheckout(root: string, visit: (name: string, path: string, kind: 'dir' | 'link' | 'file') => Promise<void>, signal?: AbortSignal): Promise<void> {
  const dev = (await lstat(root, { bigint: true })).dev
  let count = 0
  async function visitDir(dir: string, prefix: string): Promise<void> {
    signal?.throwIfAborted()
    const names = await readdir(dir, { encoding: 'buffer' })
    for (const bytes of names) {
      const base = bytes.toString('utf8')
      if (!prefix && base === '.git') continue
      demand(++count <= 100_000 && Buffer.from(base).equals(bytes), 'unsupported worktree inventory')
      const name = `${prefix}${base}`, path = join(dir, base)
      validateName(name)
      const stat = await lstat(path, { bigint: true })
      demand(stat.dev === dev, 'worktree contains a mounted filesystem')
      if (stat.isDirectory()) { await visit(name, path, 'dir'); await visitDir(path, `${name}/`) }
      else if (stat.isSymbolicLink()) await visit(name, path, 'link')
      else { demand(stat.isFile(), 'special file in worktree'); await visit(name, path, 'file') }
    }
  }
  await visitDir(root, '')
}
