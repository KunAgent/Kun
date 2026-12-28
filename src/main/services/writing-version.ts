import { constants } from 'node:fs'
import { access, lstat, mkdtemp, open, readFile, realpath, rename, rm, copyFile } from 'node:fs/promises'
import { join, resolve, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { writingPath, type WritingVersionRequest, type WritingVersionResult } from '../../shared/writing-version'
import { execGit, gitFailure, FULL_COMMIT_ID, isSafeRepositoryPath } from './git-command'
import { gitRepositoryRoot, getGitWorkingState, gitConfigValue, parseGitStatusPorcelainV2, readPorcelainStatus } from './git-working-state'
import { serialized } from './git-commit-operations'

const diffOptions = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames']
const stale = 'Files or branch changed. Review the changes again.'
const git = async (root: string, args: string[], indexFile?: string): Promise<string> =>
  (await execGit(root, ['--literal-pathspecs', '-c', 'core.quotePath=false', ...args], { indexFile, maxBuffer: 2_000_000 })).stdout

async function history(root: string, path: string, sha?: string): Promise<WritingVersionResult> {
  const log = await git(root, ['log', '-50', '--format=%H%x00%cs%x00%s', '--', path])
  const entries = log.split('\n').filter(Boolean).map((row) => {
    const [sha, at, subject] = row.split('\0')
    return { sha, at, subject }
  })
  if (!sha) return { ok: true, type: 'history', entries }
  if (!FULL_COMMIT_ID.test(sha) || !entries.some((item) => item.sha === sha)) throw new Error(stale)
  const diff = await git(root, ['show', '--format=', ...diffOptions, sha, '--', path])
  const entry = await git(root, ['ls-tree', '-z', sha, '--', path])
  const content = /^100(?:644|755) blob /.test(entry) && /\.(md|mdx|markdown)$/i.test(path)
    ? await git(root, ['cat-file', 'blob', `${sha}:${path}`]) : null
  return { ok: true, type: 'show', diff, content: content && (content.includes('\0') || content.includes('\uFFFD')) ? null : content }
}

async function verifyFiles(root: string, paths: string[]): Promise<void> {
  for (const path of paths) {
    const file = join(root, path)
    const info = await lstat(file).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null
      throw err
    })
    if (!info) continue // tracked deletion; membership verified against the diff below
    if (!info.isFile() || await realpath(file) !== file || info.size > 32 * 1024 * 1024) throw new Error(`Not a regular writing file: ${path}`)
    if (/\.(md|mdx|markdown)$/i.test(path)) {
      const text = await readFile(file, 'utf8')
      if (text.includes('\0') || /^(?:<{7,}|>{7,})(?:\s|$)/m.test(text)) throw new Error(`Check conflict markers or binary content: ${path}`)
    }
  }
}

async function prepare(root: string, req: Extract<WritingVersionRequest, { paths: string[] }>): Promise<WritingVersionResult> {
  const { paths } = req
  const status = await readPorcelainStatus(root, true)
  const { branch, head, staged, unstaged } = parseGitStatusPorcelainV2(status.stdout)
  if (!branch || status.collapsed || staged.length || unstaged.some((entry) => entry.status === 'conflicted')) {
    throw new Error('Resolve conflicts or existing staged changes first. Work will not modify them.')
  }
  if (!paths.length || paths.length > 100 || new Set(paths).size !== paths.length ||
      paths.some((path) => !unstaged.some((entry) => entry.path === path && entry.status !== 'typechange'))) throw new Error(stale)
  await verifyFiles(root, paths)
  const dir = await mkdtemp(join(tmpdir(), 'kun-writing-'))
  const scratch = join(dir, 'index')
  try {
    // Review a private index, never stage through the user's index. Compare
    // exact Git trees (including binary files, modes and deletions), not UI text.
    await git(root, ['read-tree', head ?? '--empty'], scratch)
    await git(root, ['add', '-A', '--', ...paths], scratch)
    const actual = (await git(root, ['diff', '--cached', '--name-only', '--no-renames', '-z'], scratch)).split('\0').filter(Boolean)
    if (actual.length !== paths.length || actual.some((p) => !paths.includes(p))) throw new Error(stale)
    const tree = (await git(root, ['write-tree'], scratch)).trim()
    const stamp = { head, branch, tree }
    if (req.action === 'review') {
      const diff = await git(root, ['diff', '--cached', ...diffOptions], scratch)
      return { ok: true, type: 'review', stamp, diff }
    }
    if (!req.message.trim() || req.stamp.branch !== branch || req.stamp.head !== head || req.stamp.tree !== tree) throw new Error(stale)
    const gitPath = async (key: string): Promise<string> => resolve(root, (await git(root, ['rev-parse', '--git-path', key])).trim())
    for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge', 'sequencer']) {
      if (await lstat(await gitPath(name)).catch(() => null)) throw new Error('Finish the current Git operation first.')
    }
    // Hooks such as lint-staged can change the reviewed index before Git
    // creates the commit. Don't bypass a repository policy or commit extra
    // paths: let the author run the normal Git workflow in that case.
    for (const name of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit']) {
      const hook = await gitPath(`hooks/${name}`)
      const active = await access(hook, constants.X_OK).then(() => true, (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT' || err.code === 'EACCES') return false
        throw err
      })
      if (active) throw new Error(`Active ${name} hook. Commit in Git to run repository hooks; Work cannot guarantee the reviewed file list.`)
    }
    // Use Git's index lock convention. Keep the real index intact on a failed
    // hook. Refuse staging races including intent-to-add and sparse checkouts.
    const index = await gitPath('index')
    const lock = `${index}.lock`
    const handle = await open(lock, 'wx', 0o600)
    let installed = false
    try {
      await handle.close()
      const check = parseGitStatusPorcelainV2((await readPorcelainStatus(root, true)).stdout)
      if (check.branch !== branch || check.head !== head || check.staged.length ||
        check.unstaged.some((entry) => ['conflicted', 'added'].includes(entry.status)) ||
        /^(?!H )/m.test((await git(root, ['ls-files', '-v'])).trimEnd() || 'H ')) throw new Error(stale)
      await copyFile(scratch, lock)
      await execGit(root, ['commit', '-m', req.message.trim()], { timeout: 120_000, indexFile: scratch })
      await rename(lock, index)
      installed = true
    } finally {
      // After a successful rename another Git process can already own index.lock.
      if (!installed) await rm(lock, { force: true })
    }
    return { ok: true, type: 'done', message: (await git(root, ['rev-parse', '--short', 'HEAD'])).trim() }
  } finally { await rm(dir, { recursive: true, force: true }) }
}

async function sync(root: string, req: Extract<WritingVersionRequest, { remote: string }>): Promise<WritingVersionResult> {
  const state = await getGitWorkingState(root)
  const { branch, remote, head } = req
  if (!state.ok || !FULL_COMMIT_ID.test(head) || state.headOid !== head || state.branch !== branch || state.pushRemote !== remote || remote.startsWith('-') ||
    ['true', 'on', 'yes', '1'].includes((await gitConfigValue(root, `remote.${remote}.mirror`))?.toLowerCase() ?? '')) throw new Error(stale)
  if (req.action === 'fetch') {
    await execGit(root, ['fetch', '--no-recurse-submodules', '--no-tags', '--', remote], { timeout: 120_000 })
  } else {
    if (state.behind || (state.upstream && state.upstream !== `${remote}/${branch}`)) throw new Error('Check the upstream branch first.')
    const sha = (await git(root, ['rev-parse', '--verify', 'HEAD'])).trim()
    if (sha !== head || (await git(root, ['symbolic-ref', '--short', 'HEAD'])).trim() !== branch) throw new Error(stale)
    await execGit(root, ['push', '--no-follow-tags', '--recurse-submodules=no', '--', remote, `${sha}:refs/heads/${branch}`], { timeout: 180_000 })
  }
  return { ok: true, type: 'done', message: `${remote}/${branch}` }
}

export async function writingVersion(request: WritingVersionRequest): Promise<WritingVersionResult> {
  try {
    const root = await gitRepositoryRoot(request.workspaceRoot)
    if (!root) throw new Error('Select a Git repository.')
    const folder = relative(root, await realpath(request.workspaceRoot)).split(sep).join('/')
    const paths = 'paths' in request ? request.paths : 'path' in request ? [request.path] : []
    if (paths.some((path) => !isSafeRepositoryPath(path) || !writingPath(path) || (folder && !path.startsWith(`${folder}/`)))) {
      throw new Error('Only writing files inside this workspace are supported.')
    }
    if ('path' in request) return await history(root, request.path, request.action === 'show' ? request.sha : undefined)
    if ('paths' in request) return await serialized(root, () => prepare(root, request))
    if (folder) throw new Error('Open the repository root to synchronize.')
    return await serialized(root, () => sync(root, request))
  } catch (error) { return { ok: false, message: gitFailure(error).message } }
}
