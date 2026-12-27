import { lstat, readdir, readFile, realpath, rmdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, normalize, resolve } from 'node:path'
import { runGit } from './git-service'
import { logInfo, logWarn } from '../logger'

const PERIOD_MS = 48 * 60 * 60 * 1000
const OPERATION = /(?:\.lock$|^(?:locked|sequencer|rebase-apply|rebase-merge|BISECT_START|MERGE_MSG|(?:MERGE|REBASE|CHERRY_PICK|REVERT|BISECT)_HEAD)$)/

export type PlanWorktreeSweepResult = { removed: string[]; skipped: number }
type GitRunner = (cwd: string, args: string[]) => Promise<string>

const defaultGit: GitRunner = async (cwd, args) => {
  const { stdout, stderr } = await runGit(cwd, args, 30_000)
  if (stderr) throw new Error(stderr)
  return stdout
}

export function planWorktreeRoot(): string {
  return join(homedir(), '.kun', 'worktrees', 'plan-prompt')
}

async function realDirectory(path: string): Promise<boolean> {
  return (await lstat(path)).isDirectory() && await realpath(path) === path
}

async function idle(path: string, gitdir: string, now: number): Promise<boolean> {
  const files = [join(path, '.git'), join(gitdir, 'HEAD'), join(gitdir, 'index'), join(gitdir, 'gitdir')]
  const stamps = await Promise.all([path, gitdir, ...files].map((file) => lstat(file)))
  return stamps.slice(2).every((info) => info.isFile()) &&
    stamps.every((info) => now - info.mtimeMs >= PERIOD_MS) &&
    !(await readdir(gitdir)).some((name) => OPERATION.test(name))
}

async function clean(path: string, repo: string, git: GitRunner): Promise<boolean> {
  // Do not let our own probe refresh the index and reset the idle clock.
  const status = await git(path, ['--no-optional-locks', 'status', '--porcelain=v1', '-z',
    '--untracked-files=normal', '--ignored', '--ignore-submodules=none'])
  if (status) {
    // Removing a link to shared dependencies leaves its target untouched. A
    // populated directory, even under node_modules, may contain user edits.
    const deps = join(path, 'node_modules')
    if (status !== '!! node_modules\0' || !(await lstat(deps)).isSymbolicLink() ||
      await realpath(deps) !== join(repo, 'node_modules')) return false
  }
  // Git status may silently omit assume-unchanged or skip-worktree entries.
  const tracked = await git(path, ['ls-files', '-v', '-z'])
  return tracked.split('\0').every((entry) => !entry || entry.startsWith('H '))
}

async function sweepWorktree(path: string, git: GitRunner, now: number): Promise<boolean> {
  if (!await realDirectory(path) || !(await lstat(join(path, '.git'))).isFile()) return false
  const gitdir = normalize((await git(path, ['rev-parse', '--absolute-git-dir'])).trimEnd())
  const common = dirname(dirname(gitdir))
  const repo = dirname(common)
  if (basename(dirname(gitdir)) !== 'worktrees' || basename(common) !== '.git' ||
    basename(repo) !== basename(path) || !await realDirectory(gitdir) || !await idle(path, gitdir, now)) return false

  // A copied .git pointer is not a registered worktree. Verify both directions.
  const backlink = (await readFile(join(gitdir, 'gitdir'), 'utf8')).trimEnd()
  if (resolve(gitdir, backlink) !== join(path, '.git')) return false
  const records = (await git(repo, ['worktree', 'list', '--porcelain', '-z'])).split('\0\0')
    .map((record) => record.split('\0'))
  const [main] = records
  const matches = (line: string, expected: string): boolean =>
    line.startsWith('worktree ') && normalize(line.slice('worktree '.length)) === expected
  const linked = records.find(([line]) => matches(line, path))
  if (!matches(main[0], repo) || !main[2]?.startsWith('branch refs/heads/') ||
    !linked || linked.length !== 3 || linked[2] === main[2]) return false
  // The prompt specifies a temporary prefix, slug and unique suffix. Leave
  // custom namespaces, task branches and detached checkouts for manual review.
  const branch = /^branch refs\/heads\/((?:kun|codex)\/(?!task-)[\w.-]+-(?:[a-f0-9]{6,}|\w*\d\w*))$/.exec(linked[2])?.[1]
  if (!branch || !await clean(path, repo, git)) return false
  const head = (await git(path, ['rev-parse', 'HEAD'])).trim()
  if (linked[1] !== `HEAD ${head}` || (await git(path, ['symbolic-ref', 'HEAD'])).trim() !== `refs/heads/${branch}`) return false
  const target = main[2].slice('branch '.length)
  if ((await git(repo, ['symbolic-ref', 'HEAD'])).trim() !== target ||
    (await git(repo, ['merge-base', head, target])).trim() !== head) return false
  if (!await realDirectory(path) || !await realDirectory(gitdir) || !await idle(path, gitdir, now)) return false
  await git(repo, ['worktree', 'remove', path])
  await git(repo, ['branch', '-d', branch]).catch((error) => {
    logWarn('plan-worktree-sweep', 'Could not delete merged plan branch.', { branch, message: String(error) })
  })
  return true
}

export async function sweepPlanWorktrees(options: {
  root?: string
  now?: number
  git?: GitRunner
} = {}): Promise<PlanWorktreeSweepResult> {
  const root = resolve(options.root ?? planWorktreeRoot())
  const now = options.now ?? Date.now()
  const git = options.git ?? defaultGit
  const result: PlanWorktreeSweepResult = { removed: [], skipped: 0 }
  if (basename(root) !== 'plan-prompt' || !Number.isFinite(now) ||
    !await realDirectory(root).catch(() => false)) return result
  for (const name of await readdir(root)) {
    const dir = join(root, name)
    if (!await realDirectory(dir).catch(() => false)) continue
    const children = await readdir(dir, { withFileTypes: true }).catch(() => null)
    if (!children) continue
    let removedAny = false
    for (const child of children) {
      if (!child.isDirectory()) continue
      const path = join(dir, child.name)
      try {
        if (await sweepWorktree(path, git, now)) {
          result.removed.push(path)
          removedAny = true
          continue
        }
      } catch (error) {
        logWarn('plan-worktree-sweep', 'Skipped a plan worktree.', { path, message: String(error) })
      }
      result.skipped += 1
    }
    if (removedAny || (!children.length && now - (await lstat(dir)).mtimeMs >= PERIOD_MS)) {
      if (await realDirectory(dir)) await rmdir(dir).catch(() => undefined)
    }
  }
  if (result.removed.length > 0) {
    logInfo('plan-worktree-sweep', 'Removed merged plan worktrees.', { removed: result.removed })
  }
  return result
}

/** Catch up after startup; anchor the recurring timer to that first sweep. */
export function startPlanWorktreeSweeper(sweep: () => Promise<unknown> = sweepPlanWorktrees): () => void {
  let running = false
  let timer: ReturnType<typeof setInterval> | undefined
  const run = async (): Promise<void> => {
    if (running) return
    running = true
    try {
      await sweep()
    } catch (error) {
      logWarn('plan-worktree-sweep', 'Plan worktree sweep failed.', { message: String(error) })
    } finally {
      running = false
    }
  }
  const first = setTimeout(() => {
    timer = setInterval(() => { void run() }, PERIOD_MS)
    timer.unref()
    void run()
  }, 60_000)
  first.unref()
  return () => { clearTimeout(first); clearInterval(timer) }
}
