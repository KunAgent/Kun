import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export type ReclaimGitRecord = {
  workspaceId: string
  isolation: string
  sourceRoot: string
  repositoryRoot?: string
  path: string
  branch?: string
  baseRevision?: string
  environmentFill?: { readonly shared: readonly string[]; readonly copied: readonly string[] }
  reclaimGitIdentity?: ReclaimGitIdentity
  reclaimGitEnvironment?: { [name: string]: string }
  state?: string
  deliveryEvidence?: Record<string, unknown>
  delivery?:
    | { mode: 'apply-patch'; baseRevision: string; patchDigest: string; patchArtifactId?: string }
    | { mode: 'merge-branch'; baseRevision: string; headRevision: string; targetRef: string; patchArtifactId?: string }
  reclamation?: { status: string; branchTip?: string }
}

type FileIdentity = readonly [dev: string, ino: string, birthtimeNs: string]

/** Persist this server-side at allocation; never reconstruct it during reclamation. */
export type ReclaimGitIdentity = {
  workspaceId: string
  path: string
  repositoryRoot: string
  branch: string
  baseRevision: string
  commonDir: string
  gitDir: string
  commonFile: FileIdentity
  adminFile: FileIdentity
  checkoutFile: FileIdentity
  dotGitFile: FileIdentity
}

export type ReclaimGitRootOptions = { worktreeRoot: string; signal?: AbortSignal }

export class ReclaimGitBlocked extends Error {
  constructor(readonly reason: string) { super(reason) }
}

export function demand(value: unknown, reason: string): asserts value {
  if (!value) throw new ReclaimGitBlocked(reason)
}

export const isOid = (value: string | undefined): value is string => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value ?? '')
export const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

// Repository addressing, alternates, replacement commands and process config must not
// be inherited from a worker's shell. Disable optional index writes for all reads.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key)))
Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' })

export async function git(cwd: string, args: string[], options: {
  signal?: AbortSignal
  input?: Buffer
  env?: Record<string, string>
  allow?: readonly number[]
} = {}): Promise<{ code: number; bytes: Buffer; text: string }> {
  return new Promise((done, fail) => {
    const child = execFile('git', [
      '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
      '-c', 'core.ignorestat=false', '-c', 'core.filemode=true',
      '-c', 'core.checkStat=default', '-c', 'core.trustctime=true',
      '-c', 'core.untrackedCache=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
      ...args
    ], {
      cwd, env: { ...env, ...options.env }, encoding: 'buffer', signal: options.signal,
      timeout: 30_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true
    }, (error, stdout) => {
      const code = error ? error.code : 0
      if (typeof code !== 'number' || (code && !options.allow?.includes(code))) {
        fail(new ReclaimGitBlocked(`git failed: ${args[0]} (${String(error?.signal ?? code)})`))
        return
      }
      done({ code, bytes: stdout, text: decode(stdout) })
    })
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(options.input)
  })
}

export function decode(bytes: Buffer): string {
  return bytes.toString('utf8')
}

export async function line(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  const { bytes, text } = await git(cwd, args, { signal })
  demand(Buffer.from(text).equals(bytes) && text.endsWith('\n') && !/[\r\n\0]/.test(text.slice(0, -1)), 'ambiguous Git output')
  return text.slice(0, -1)
}

export function nul(bytes: Buffer): string[] {
  const text = decode(bytes)
  demand(Buffer.from(text).equals(bytes) && (!text || text.endsWith('\0')), 'unsupported Git pathname encoding')
  return text ? text.slice(0, -1).split('\0') : []
}

async function info(path: string, kind: 'file' | 'directory'): Promise<FileIdentity> {
  const stat = await lstat(path, { bigint: true })
  demand(kind === 'file' ? stat.isFile() : stat.isDirectory(), `unexpected ${kind} identity`)
  return [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export function expectedReclaimWorktreePath(worktreeRoot: string, repositoryRoot: string, id: string): string {
  demand(/^tws_[a-z0-9]{8,32}$/.test(id), 'invalid workspace ID')
  const name = basename(repositoryRoot).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-|-$/g, '') || 'repo'
  const hash = createHash('sha256').update(repositoryRoot).digest('hex').slice(0, 8)
  return join(worktreeRoot, `${name}-${hash}`, id)
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, (error: unknown) => {
    if (!missing(error)) throw error
    return false
  })
}

type Registration = { path: string; head?: string; branch?: string; blocked?: boolean; bare?: boolean; prunable?: boolean }

async function registrations(repo: string, signal?: AbortSignal): Promise<Registration[]> {
  const rows = nul((await git(repo, ['worktree', 'list', '--porcelain', '-z'], { signal })).bytes)
  const result: Registration[] = []
  let entry: Registration | undefined
  for (const field of rows) {
    if (field.startsWith('worktree ') && !entry) entry = { path: field.slice(9) }
    else if (entry && field === '') { result.push(entry); entry = undefined }
    else if (entry && field.startsWith('HEAD ')) entry.head = field.slice(5)
    else if (entry && field.startsWith('branch ')) entry.branch = field.slice(7)
    else if (entry && field === 'bare') entry.bare = true
    else if (entry && /^prunable(?: |$)/.test(field)) entry.prunable = true
    else if (entry && /^(?:detached|locked(?: .*|))$/s.test(field)) entry.blocked = true
    else demand(false, 'unexpected Git worktree registration')
  }
  demand(!entry && result.length, 'incomplete Git worktree registration')
  return result
}

export type ReclaimCheckout = { kind: 'present'; identity: ReclaimGitIdentity; head: string; ref: string }

async function inspect(record: ReclaimGitRecord, options: ReclaimGitRootOptions, atCreation: boolean): Promise<ReclaimCheckout | { kind: 'absent' }> {
  const repo = record.repositoryRoot, branch = record.branch, base = record.baseRevision
  const { signal } = options
  demand(record.isolation === 'worktree' && repo && branch && isOid(base), 'not a host worktree record')
  demand(isAbsolute(repo) && resolve(repo) === repo && await realpath(repo) === repo, 'repository path is an alias')
  const root = options.worktreeRoot
  demand(isAbsolute(root) && resolve(root) === root && await realpath(root) === root, 'worktree root is not canonical')
  const path = expectedReclaimWorktreePath(root, repo, record.workspaceId)
  demand(path === record.path && !/[\r\n\0]/.test(path), 'worktree path does not match allocation')
  demand(!inside(path, repo) && !inside(repo, path) && path !== repo, 'worktree overlaps source repository')
  const source = await realpath(record.sourceRoot)
  demand(path !== resolve(record.sourceRoot) && source !== path && !inside(path, source), 'worktree includes the source checkout')
  if (await exists(dirname(path))) demand(await realpath(dirname(path)) === dirname(path), 'worktree parent is an alias')
  const ref = `refs/heads/${branch}`
  await line(repo, ['check-ref-format', '--normalize', ref], signal).then((valid) => demand(valid === ref, 'invalid task branch'))
  demand(await line(repo, ['rev-parse', '--show-toplevel'], signal) === repo, 'repository root is not a checkout root')
  const commonDir = await line(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'], signal)
  demand(await realpath(commonDir) === commonDir && !inside(path, commonDir) && commonDir !== path, 'unsafe Git common directory')
  const commonFile = await info(commonDir, 'directory')
  const expected = record.reclaimGitIdentity
  if (!atCreation) {
    demand(expected && expected.workspaceId === record.workspaceId && expected.path === path &&
      expected.repositoryRoot === repo && expected.branch === branch && expected.baseRevision === base &&
      expected.commonDir === commonDir && same(expected.commonFile, commonFile), 'missing or changed host creation identity')
  }
  const rows = await registrations(repo, signal)
  const matching: Registration[] = []
  for (const row of rows) {
    demand(isAbsolute(row.path), 'relative Git registration')
    const real = await realpath(row.path).catch((error: unknown) => { if (!missing(error)) throw error; return undefined })
    if (resolve(row.path) === path || real === path) matching.push(row)
  }
  if (!(await exists(path))) {
    demand(!atCreation && !matching.length, 'worktree directory missing but still registered')
    demand(expected && !(await exists(expected.gitDir)), 'worktree administrative directory still exists')
    return { kind: 'absent' }
  }
  demand(await realpath(path) === path && matching.length === 1 && matching[0] !== rows[0], 'not an exact linked worktree registration')
  const row = matching[0]!
  demand(row.path === path && !row.blocked && !row.prunable && !row.bare && row.branch === ref && isOid(row.head) &&
    rows.filter((item) => item.branch === ref).length === 1, 'locked, detached or mismatched Git worktree')
  const checkoutFile = await info(path, 'directory')
  const dotGitFile = await info(join(path, '.git'), 'file')
  demand(await line(path, ['rev-parse', '--show-toplevel'], signal) === path, 'worktree is not the Git checkout root')
  demand(await line(path, ['rev-parse', '--path-format=absolute', '--git-common-dir'], signal) === commonDir, 'worktree common directory differs')
  const gitDir = await line(path, ['rev-parse', '--absolute-git-dir'], signal)
  demand(dirname(gitDir) === join(commonDir, 'worktrees') && await realpath(gitDir) === gitDir, 'worktree administrative directory differs')
  const adminFile = await info(gitDir, 'directory')
  const gitDirBacklink = join(gitDir, 'gitdir')
  const backlinkFile = await lstat(gitDirBacklink)
  const expectedBacklink = Buffer.from(`${join(path, '.git')}\n`)
  demand(backlinkFile.isFile() && backlinkFile.size === expectedBacklink.length, 'invalid worktree registration backlink')
  const backlink = await readFile(gitDirBacklink)
  demand(backlink.equals(expectedBacklink), 'worktree registration backlink does not match checkout')
  demand(await line(path, ['symbolic-ref', '--no-recurse', 'HEAD'], signal) === ref, 'worktree HEAD names a different branch')
  const symref = await git(repo, ['symbolic-ref', '--quiet', '--no-recurse', ref], { signal, allow: [1] })
  demand(symref.code === 1, 'task branch is a symbolic ref')
  const head = await line(path, ['rev-parse', '--verify', 'HEAD^{commit}'], signal)
  demand(head === row.head && head === await line(repo, ['rev-parse', '--verify', `${ref}^{commit}`], signal), 'worktree HEAD changed')
  if (atCreation) demand(head === base, 'allocation HEAD does not match base')
  for (const name of ['locked', 'rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD', 'sequencer', 'BISECT_START', 'index.lock', 'HEAD.lock']) {
    demand(!(await exists(join(gitDir, name))), `Git operation in progress: ${name}`)
  }
  for (const name of ['shallow', 'info/grafts', 'packed-refs.lock', `${ref}.lock`]) {
    demand(!(await exists(join(commonDir, name))), `repository history or ref state is unsafe: ${name}`)
  }
  const identity: ReclaimGitIdentity = { workspaceId: record.workspaceId, path, repositoryRoot: repo, branch, baseRevision: base, commonDir, gitDir, commonFile, adminFile, checkoutFile, dotGitFile }
  if (!atCreation) demand(expected && same(expected.adminFile, adminFile) && same(expected.checkoutFile, checkoutFile) &&
    same(expected.dotGitFile, dotGitFile) && expected.gitDir === gitDir, 'worktree was replaced after allocation')
  return { kind: 'present', identity, head, ref }
}

export async function captureReclaimGitIdentity(record: ReclaimGitRecord, options: ReclaimGitRootOptions): Promise<ReclaimGitIdentity> {
  const checkout = await inspect(record, options, true)
  demand(checkout.kind === 'present', 'allocated Git worktree is absent')
  return checkout.identity
}

/** Only a missing, host-allocated, unchanged checkout. Never prune the repository globally. */
export async function inspectStaleRegistration(record: ReclaimGitRecord, root: string): Promise<string> {
  const id = record.reclaimGitIdentity, repo = record.repositoryRoot
  demand(id && repo && record.isolation === 'worktree' && record.deliveryEvidence?.kind === 'no-change' &&
    id.workspaceId === record.workspaceId && id.branch === record.branch && id.baseRevision === record.baseRevision &&
    id.repositoryRoot === repo && id.path === record.path && await realpath(repo) === repo &&
    id.path === expectedReclaimWorktreePath(root, repo, record.workspaceId) && !await exists(id.path), 'not a missing managed checkout')
  const common = await line(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const admin = id.gitDir
  demand(common === id.commonDir && same(await info(common, 'directory'), id.commonFile) &&
    dirname(admin) === join(common, 'worktrees') && await realpath(admin) === admin &&
    same(await info(admin, 'directory'), id.adminFile), 'administrative directory changed')
  const rows = await registrations(repo)
  const ref = `refs/heads/${id.branch}`
  const matches = rows.filter(row => row.path === record.path || row.branch === ref)
  const row = matches[0]
  demand(matches.length === 1 && row && row !== rows[0] && row.path === record.path && row.branch === ref &&
    !row.blocked && !row.bare && row.prunable && row.head === id.baseRevision, 'not an isolated stale registration')
  for (const [name, value] of [['gitdir', join(id.path, '.git')], ['HEAD', `ref: ${ref}`], ['commondir', '../..']] as const) {
    const file = join(admin, name)
    demand((await lstat(file)).isFile() && (await readFile(file, 'utf8')) === `${value}\n`, 'unexpected registration file')
  }
  demand((await lstat(join(admin, 'index'))).isFile(), 'missing index')
  await git(repo, [`--git-dir=${admin}`, `--work-tree=${repo}`, 'diff-index', '--quiet', '--cached', '--no-ext-diff', '--no-textconv', id.baseRevision, '--'])
  return admin
}

/** Registration recovery must not attach stale administration to a replacement checkout or ref. */
export async function verifyRegistrationRestore(id: ReclaimGitIdentity, root: string, source: string) {
  const repo = id.repositoryRoot
  demand(id.path === expectedReclaimWorktreePath(root, repo, id.workspaceId) &&
    await realpath(repo) === repo && !(await exists(id.path)) && !await exists(id.gitDir) &&
    dirname(id.gitDir) === join(id.commonDir, 'worktrees') && await realpath(dirname(id.gitDir)) === dirname(id.gitDir) &&
    await line(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']) === id.commonDir &&
    same(await info(id.commonDir, 'directory'), id.commonFile) && same(await info(source, 'directory'), id.adminFile),
  'workspace registration changed')
  const ref = `refs/heads/${id.branch}`
  demand(!(await registrations(repo)).some(row => row.path === id.path || row.branch === ref) &&
    await line(repo, ['rev-parse', '--verify', ref]) === id.baseRevision, 'workspace branch changed')
}

export function inspectReclaimCheckout(record: ReclaimGitRecord, options: ReclaimGitRootOptions): ReturnType<typeof inspect> {
  return inspect(record, options, false)
}
