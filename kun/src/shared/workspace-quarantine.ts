import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, readlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

/** Compare across a same-volume rename. Only the root ctime changes on rename;
 * single-file outputs additionally carry a content digest. Never walk links. */
export async function inspectQuarantineTree(source: string, name: string, dev: bigint, signal?: AbortSignal) {
  const files = new Set<string>()
  const physical = new Set<string>()
  const links: string[] = []
  const digest = createHash('sha256').update(name)
  let bytes = 0, newest = 0, count = 0, shared = false
  let rootChange = ''
  async function visit(path: string, key: string): Promise<void> {
    signal?.throwIfAborted()
    const stat = await lstat(path, { bigint: true })
    if (stat.dev !== dev || ++count > 250_000) throw new Error('Unexpected volume or oversized output')
    if (!key) rootChange = String(stat.ctimeNs)
    digest.update(`${key}\0${stat.dev}:${stat.ino}:${stat.mode}:${key ? stat.ctimeNs : ''}:${stat.mtimeNs}:${stat.size}:${stat.nlink}\0`)
    newest = Math.max(newest, Number(stat.mtimeMs))
    if (stat.isSymbolicLink() && key && name === 'node_modules') {
      const target = await readlink(path)
      digest.update(`${target}\0`)
      if (isAbsolute(target)) shared = true
      else links.push(relative(source, resolve(dirname(path), target)).split('\\').join('/'))
      return
    }
    physical.add(key)
    if (stat.isDirectory()) {
      for (const entry of (await readdir(path)).sort()) {
        if (/[\\\0]/.test(entry) || /^(?:\.git|\.env(?:\..*)?|\.ssh|\.npmrc|\.hg|\.svn|.*\.(?:pem|key))$/i.test(entry)) {
          throw new Error('Private or unsupported output')
        }
        await visit(join(path, entry), key ? `${key}/${entry}` : entry)
      }
    } else if (stat.isFile()) {
      if (stat.nlink !== 1n) shared = true
      if (!key) {
        if (stat.size > 8 * 1024 ** 2) throw new Error('Oversized marker')
        digest.update(await readFile(path))
      }
      files.add(key)
      if (stat.nlink === 1n) bytes += Number(stat.blocks * 512n || stat.size)
    } else throw new Error('Unsupported or linked output')
  }
  await visit(source, '')
  if (!files.size) throw new Error('Empty output')
  // Only relative targets independently observed as physical entries are safe.
  // Neither a dependency store nor the target of a symlink is ever traversed.
  if (links.some(target => !target || !physical.has(target))) shared = true
  const seal = digest.digest('hex')
  const fingerprint = createHash('sha256').update(`${seal}:${rootChange}`).digest('hex')
  return { name, source, files, bytes, newest, fingerprint, seal, shared }
}
