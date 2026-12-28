import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { inspectQuarantineTree as inspectTree } from '../shared/workspace-quarantine.js'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import { demand, git, inspectReclaimCheckout, inspectStaleRegistration, missing } from './reclaim-git-identity.js'
import { differences, equalsEntry, physicalEntry, readMap, trustedLeaf } from './reclaim-git-tree.js'
import { assertWorkspaceWriteFence, withWorkspaceWriteCommit, workspaceWriteMutexContext } from './workspace-git.js'

export type Residue = {
  name: string; source: string; bytes: number; fingerprint: string; newest: number; seal: string; shared?: boolean
  kind: 'registration' | 'dependencies' | 'build' | 'buildLog' | 'cache' | 'temporary'
}

// Never infer disposability from a directory name or .gitignore alone. Even
// recognized build trees/dependencies need item-by-item review, not auto-clean.
const roots = ['node_modules', '.vite', '.next', '.turbo', 'target', 'dist', 'build', '.gradle', '__pycache__', 'tsconfig.tsbuildinfo']
const buildLog = /^(?:build|check|test)(?:-[0-9]{4}-?[0-9]{2}-?[0-9]{2})?\.log$/
const day = 86_400_000

async function outputKind(tree: Awaited<ReturnType<typeof inspectTree>>, tracked: Set<string>): Promise<Residue['kind'] | undefined> {
  const { source, name, files } = tree
  const json = async (key: string) => {
    if (!files.has(key)) return null
    const path = key ? join(source, key) : source
    demand((await lstat(path)).size <= 8 * 1024 ** 2, 'oversized build marker')
    return JSON.parse(await readFile(path, 'utf8'))
  }
  if (buildLog.test(name) && files.has('')) {
    // No generic *.log cleanup. Require both a tracked project marker and
    // matching tool output in an ignored, complete, manually reviewed file.
    const head = (await readFile(source, 'utf8')).slice(0, 4096)
    if ((tracked.has('package.json') && /^(?:> \S+ (?:build|test|check)\b|vite v\d+\.\d+\.\d+ building|\s*RUN\s+v\d+\.\d+\.\d+ )/m.test(head)) ||
        (tracked.has('Cargo.toml') && /^\s*(?:Compiling|Checking) \S+ v\d+\.\d+\.\d+/m.test(head)) ||
        (tracked.has('pom.xml') && /^\[INFO\] (?:Scanning for projects|Building )/m.test(head)) ||
        ((tracked.has('build.gradle') || tracked.has('build.gradle.kts')) && /^> Task :\S+/m.test(head))) return 'buildLog'
    return
  }
  switch (name) {
    case 'tsconfig.tsbuildinfo': {
      const marker = await json('')
      if (tracked.has('tsconfig.json') && typeof marker?.version === 'string' && Array.isArray(marker.fileInfos) &&
          Array.isArray(marker.fileNames) && marker.fileNames.length === marker.fileInfos.length) return 'temporary'
      break
    }
    case '__pycache__':
      for (const file of files) {
        const match = /^([\w-]+)\.cpython-\d+(?:\.opt-\d+)?\.pyc$/.exec(file)
        if (!match || !tracked.has(`${match[1]}.py`)) return
        const path = join(source, file)
        if ((await lstat(path)).size > 8 * 1024 ** 2) return
        const data = await readFile(path)
        if (data.length < 17 || data[2] !== 13 || data[3] !== 10 || (data[16]! & 0x7f) !== 99) return
      }
      return 'cache'
    case 'node_modules':
      if (tracked.has('package.json') && tracked.has('package-lock.json') && (await json('.package-lock.json'))?.lockfileVersion) return 'dependencies'
      if (tracked.has('package.json') && tracked.has('pnpm-lock.yaml') && files.has('.modules.yaml')) return 'dependencies'
      if (tracked.has('package.json') && tracked.has('yarn.lock') && files.has('.yarn-integrity')) return 'dependencies'
      break
    case 'target':
      if (tracked.has('Cargo.toml') && files.has('CACHEDIR.TAG') && (await json('.rustc_info.json'))?.rustc_fingerprint !== undefined) return 'build'
      break
    case '.gradle':
      if ((tracked.has('build.gradle') || tracked.has('build.gradle.kts')) && files.has('buildOutputCleanup/cache.properties')) return 'build'
      break
    default:
      if (!tracked.has('package.json')) return
      if (name === '.vite' && (await json('deps/_metadata.json'))?.hash) return 'build'
      if (name === '.next' && files.has('BUILD_ID') && files.has('build-manifest.json')) return 'build'
      if (name === '.turbo' && [...files].some(file => /^cache\/[\da-f]+\.tar\.zst$/.test(file))) return 'build'
      if (['dist', 'build'].includes(name) && (files.has('.vite/manifest.json') || files.has('asset-manifest.json'))) return 'build'
  }
}

/** A stale registration may still contain the only index or reflog. Only accept
 * a host-owned, unmodified base registration. Never prune a repository globally. */
async function staleRegistration(record: TaskWorkspaceRecord, root: string): Promise<Residue[]> {
  const gitDir = await inspectStaleRegistration(record, root)
  const baseRevision = record.baseRevision
  const tree = await inspectTree(gitDir, 'registration', (await lstat(root, { bigint: true })).dev)
  demand(!tree.shared && [...tree.files].every(file => ['gitdir', 'index', 'HEAD', 'commondir', 'ORIG_HEAD', 'logs/HEAD'].includes(file)) &&
    tree.files.has('index'), 'unexpected registration data')
  if (tree.files.has('ORIG_HEAD')) demand((await readFile(join(gitDir, 'ORIG_HEAD'), 'utf8')).trim() === baseRevision, 'original tip changed')
  if (tree.files.has('logs/HEAD')) {
    for (const line of (await readFile(join(gitDir, 'logs/HEAD'), 'utf8')).trim().split('\n')) {
      demand(line.split(' ').slice(0, 2).every(oid => oid === baseRevision || /^0+$/.test(oid)), 'unique reflog history')
    }
  }
  return [{ ...tree, kind: 'registration' }]
}

export async function inspectResidue(record: TaskWorkspaceRecord, root: string, now: number): Promise<Residue[]> {
  const signal = workspaceWriteMutexContext.getStore()?.signal
  const stat = await lstat(record.path, { bigint: true }).catch(error => { if (!missing(error)) throw error; return null })
  if (!stat) return (await staleRegistration(record, root)).filter(item => item.newest <= now - 2 * day)
  const names = (await readdir(record.path)).filter(name => roots.includes(name) || buildLog.test(name))
  if (!names.length) return []
  const checkout = await inspectReclaimCheckout(record, { worktreeRoot: root, signal })
  demand(checkout.kind === 'present', 'checkout missing')
  if (checkout.head !== record.baseRevision) {
    const proof = record.deliveryEvidence
    demand(proof?.kind === 'merge-branch' && proof.headRevision === checkout.head && proof.workspaceId === record.workspaceId &&
      proof.targetRef.startsWith('refs/heads/'), 'unverified task changes')
    await git(checkout.identity.repositoryRoot, ['merge-base', '--is-ancestor', checkout.head, proof.targetRef], { signal })
  }
  const index = await readMap(record.path, signal)
  demand(!differences(index, await readMap(record.path, signal, checkout.head)).length &&
    !(await git(record.path, ['ls-files', '--others', '--exclude-standard', '-z'], { signal })).bytes.length, 'uncommitted changes')
  for (const [name, entry] of index) {
    const path = await trustedLeaf(record.path, name)
    demand(path && equalsEntry(entry, await physicalEntry(path, checkout.head.length, signal)), 'changed working tree')
  }
  const tracked = new Set(index.keys())
  const results: Residue[] = []
  for (const name of names) {
    if ([...tracked].some(path => path === name || path.startsWith(`${name}/`))) continue
    const source = join(record.path, name)
    if ((await git(record.path, ['check-ignore', '-q', '--', name], { signal, allow: [1] })).code !== 0) continue
    const uncertain = () => {
      if (name === 'node_modules') results.push({ name, source, kind: 'dependencies', shared: true,
        newest: 0, bytes: 0, seal: '', fingerprint: '' })
    }
    if (record.environmentFill?.shared.some(path => path === name || path.startsWith(`${name}/`)) ||
        (await lstat(source)).isSymbolicLink() || await realpath(source).catch(() => null) !== source) {
      uncertain()
      continue
    }
    try {
      const tree = await inspectTree(source, name, stat.dev, signal)
      if (tree.newest > now - 2 * day) continue
      const kind = await outputKind(tree, tracked)
      if (kind && (!tree.shared || kind === 'dependencies')) results.push({ ...tree, kind })
      else uncertain()
    } catch { signal?.throwIfAborted(); uncertain() }
  }
  return results
}

/** A single atomic rename, journal first. Same manifest as desktop StorageTrash;
 * never fall back to copy-and-delete, including across mount points. */
export async function quarantineResidue(root: string, item: Residue, record: TaskWorkspaceRecord, now: number, check: () => Promise<boolean>) {
  demand(basename(root) === 'tasks' && basename(dirname(root)) === 'worktrees', 'unknown task root')
  const identity = record.reclaimGitIdentity
  demand(identity && !item.shared && item.seal, 'unverified output or shared dependency')
  const dev = (await lstat(root, { bigint: true })).dev
  const trash = join(dirname(dirname(root)), 'trash', 'storage-cleanup')
  for (const dir of [dirname(trash), trash]) {
    await mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
    demand(await realpath(dir) === dir, 'unexpected trash destination')
  }
  const runId = `workspace-${randomUUID()}`
  const dir = join(trash, runId)
  await mkdir(dir, { mode: 0o700 })
  const commit = async () => {
    await assertWorkspaceWriteFence()
    demand(await check() && await realpath(item.source) === item.source, 'workspace no longer idle')
    if (item.kind === 'registration') demand(await lstat(record.path).then(() => false, missing), 'checkout returned')
    const target = join(dir, 'entry')
    demand((await inspectTree(item.source, item.name, dev)).fingerprint === item.fingerprint, 'output changed during final check')
    await writeFile(join(dir, 'manifest.pending'), JSON.stringify({
      runId, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 7 * day).toISOString(),
      workspace: { identity, name: item.name, seal: item.seal },
      entries: [{ original: item.source, stored: 'entry', bytes: item.bytes }]
    }), { flag: 'wx', mode: 0o600 })
    await rename(item.source, target)
    // Do not arm expiration until the exact isolated tree has been checked.
    try {
      const moved = await inspectTree(target, item.name, dev)
      demand(!moved.shared && moved.seal === item.seal, 'isolated output changed')
    } catch {
      let restored = false
      try {
        demand(await realpath(dirname(item.source)) === dirname(item.source) &&
          await lstat(item.source).then(() => false, missing), 'destination occupied')
        if (item.kind !== 'registration') {
          demand((await inspectReclaimCheckout(record, { worktreeRoot: root })).kind === 'present', 'checkout changed')
        } else demand(await lstat(record.path).then(() => false, missing), 'checkout returned')
        const info = await lstat(target)
        if (info.isDirectory()) await rename(target, item.source)
        else if (info.isFile()) { await link(target, item.source); await unlink(target) }
        else demand(false, 'unsafe output')
        restored = true
      } catch { /* Keep the journal and isolated entry for non-expiring manual recovery. */ }
      throw new Error(restored ? 'Output changed during cleanup; restored to the workspace.' :
        'Output changed during cleanup; protected in cleanup trash. Review before restoring.')
    }
    await rename(join(dir, 'manifest.pending'), join(dir, 'manifest.json'))
  }
  await withWorkspaceWriteCommit(commit)
}
