import { execFileSync } from 'node:child_process'
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startPlanWorktreeSweeper, sweepPlanWorktrees } from './plan-worktree-sweeper'

vi.mock('../logger', () => ({ logInfo: vi.fn(), logWarn: vi.fn() }))

const period = 48 * 60 * 60 * 1000
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' })

describe('sweepPlanWorktrees', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

  function setup() {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'kun-sweep-')))
    dirs.push(base)
    const repo = join(base, 'repo')
    const root = join(base, 'plan-prompt')
    mkdirSync(repo)
    git(repo, 'init', '-b', 'main')
    git(repo, 'config', 'user.email', 't@t')
    git(repo, 'config', 'user.name', 't')
    git(repo, 'config', 'commit.gpgsign', 'false')
    writeFileSync(join(repo, 'a.txt'), '1')
    writeFileSync(join(repo, '.gitignore'), '.env\nnode_modules\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'init')
    function add(name: string, branch = `codex/${name}-abc123`, parent = root): string {
      const wt = join(parent, name, 'repo')
      mkdirSync(dirname(wt), { recursive: true })
      git(repo, 'worktree', 'add', '-b', branch, wt, 'main')
      return wt
    }
    const sweep = () => sweepPlanWorktrees({ root, now: Date.now() + period + 5000 })
    return { repo, root, base, add, sweep }
  }

  it('removes a merged temporary worktree at exactly 48h, without pruning other registrations', async () => {
    const { repo, root, base, add } = setup()
    const stale = add('stale', 'other', join(base, 'outside'))
    rmSync(stale, { recursive: true })
    const wt = add('merged')
    git(wt, 'commit', '--allow-empty', '-m', 'work')
    git(repo, 'merge', '--ff-only', 'codex/merged-abc123')
    const index = join(git(wt, 'rev-parse', '--absolute-git-dir').trim(), 'index')
    const stamp = new Date(Date.now() + 60_000)
    utimesSync(index, stamp, stamp)
    const boundary = statSync(index).mtimeMs + period
    expect((await sweepPlanWorktrees({ root, now: boundary - 1 })).removed).toEqual([])
    expect(existsSync(wt)).toBe(true)
    expect((await sweepPlanWorktrees({ root, now: boundary })).removed).toEqual([wt])
    expect(existsSync(dirname(wt))).toBe(false)
    expect(git(repo, 'branch', '--list', 'codex/merged-abc123')).toBe('')
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(stale)
  })

  it('does not count a backup branch as a merge into the main checkout', async () => {
    const { add, sweep } = setup()
    const wt = add('unique')
    git(wt, 'commit', '--allow-empty', '-m', 'unique')
    git(wt, 'branch', 'backup')
    expect((await sweep()).removed).toEqual([])
    expect(existsSync(wt)).toBe(true)
  })

  it.each(['modified', 'staged', 'untracked', 'ignored', 'hidden', 'dependencies'])('preserves %s changes', async (kind) => {
    const { add, sweep } = setup()
    const wt = add('dirty')
    if (kind === 'hidden') git(wt, 'update-index', '--assume-unchanged', 'a.txt')
    const file = kind === 'ignored' ? '.env' : kind === 'untracked' ? 'notes' :
      kind === 'dependencies' ? 'node_modules/notes' : 'a.txt'
    mkdirSync(dirname(join(wt, file)), { recursive: true })
    writeFileSync(join(wt, file), 'keep me')
    if (kind === 'staged') git(wt, 'add', '.')
    expect((await sweep()).removed).toEqual([])
    expect(existsSync(join(wt, file))).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('unlinks shared dependencies without touching the source', async () => {
    const { add, repo, sweep } = setup()
    const wt = add('shared')
    const deps = join(repo, 'node_modules')
    mkdirSync(deps)
    writeFileSync(join(deps, 'keep'), '1')
    symlinkSync(deps, join(wt, 'node_modules'), 'dir')
    expect((await sweep()).removed).toEqual([wt])
    expect(existsSync(join(deps, 'keep'))).toBe(true)
  })

  it('keeps locked, in-progress, detached and user checkouts', async () => {
    const { add, repo, sweep } = setup()
    const locked = add('locked')
    git(repo, 'worktree', 'lock', locked)
    const busy = add('busy')
    mkdirSync(join(git(busy, 'rev-parse', '--absolute-git-dir').trim(), 'rebase-merge'))
    const detached = add('detached')
    git(detached, 'checkout', '--detach')
    const user = add('personal', 'feature/my-work')
    expect((await sweep()).removed).toEqual([])
    for (const wt of [locked, busy, detached, user]) expect(existsSync(wt)).toBe(true)
  })

  it('never runs Git through directory links, tasks roots or deeper paths', async () => {
    const { base, root, add } = setup()
    const tasks = join(base, 'tasks')
    const outside = add('outside', 'kun/plan-abc123', tasks)
    mkdirSync(join(root, 'second'), { recursive: true })
    symlinkSync(dirname(outside), join(root, 'first'), 'junction')
    symlinkSync(outside, join(root, 'second', 'repo'), 'junction')
    const alias = join(base, 'alias', 'plan-prompt')
    mkdirSync(dirname(alias))
    symlinkSync(tasks, alias, 'junction')
    add('deep', 'codex/deep-abc123', join(root, 'nested'))
    const probe = vi.fn(async () => '')
    for (const dir of [root, tasks, alias]) await sweepPlanWorktrees({ root: dir, git: probe, now: Date.now() + period + 5000 })
    expect(probe).not.toHaveBeenCalled()
    expect(existsSync(outside)).toBe(true)
  })

  it('rejects a copied pointer to a registered checkout', async () => {
    const { base, root, add, sweep } = setup()
    const wt = add('original', 'kun/plan-abc123', join(base, 'outside'))
    const copy = join(root, 'copy', 'repo')
    mkdirSync(copy, { recursive: true })
    copyFileSync(join(wt, '.git'), join(copy, '.git'))
    expect((await sweep()).removed).toEqual([])
    expect(existsSync(wt)).toBe(true)
  })

  it('skips an unknown status without blocking another candidate', async () => {
    const { root, add } = setup()
    const failed = add('a')
    const good = add('b', 'kun/plan-abc123')
    const result = await sweepPlanWorktrees({ root, now: Date.now() + period + 5000, git: async (cwd, args) => {
      if (cwd === failed && args.includes('status')) throw new Error('timeout')
      return git(cwd, ...args)
    } })
    expect(result).toEqual({ removed: [good], skipped: 1 })
    expect(existsSync(failed)).toBe(true)
  })
})

describe('startPlanWorktreeSweeper', () => {
  afterEach(() => { vi.useRealTimers() })

  it('catches up after startup, skips overlaps and stops on disposal', async () => {
    vi.useFakeTimers()
    let finish!: () => void
    const sweep = vi.fn(async () => {}).mockImplementationOnce(() => new Promise<void>((done) => { finish = done }))
    const stop = startPlanWorktreeSweeper(sweep)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(sweep).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(sweep).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(period)
    expect(sweep).toHaveBeenCalledTimes(1)
    finish()
    await vi.advanceTimersByTimeAsync(period - 1)
    expect(sweep).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sweep).toHaveBeenCalledTimes(2)
    stop()
    await vi.advanceTimersByTimeAsync(period * 2)
    expect(sweep).toHaveBeenCalledTimes(2)
  })

  it('cancels startup and recovers next period after a failed sweep on restart', async () => {
    vi.useFakeTimers()
    const sweep = vi.fn(async () => {}).mockRejectedValueOnce(new Error('timeout'))
    startPlanWorktreeSweeper(sweep)()
    await vi.advanceTimersByTimeAsync(period)
    expect(sweep).not.toHaveBeenCalled()
    const stop = startPlanWorktreeSweeper(sweep)
    await vi.advanceTimersByTimeAsync(60_000 + period)
    expect(sweep).toHaveBeenCalledTimes(2)
    stop()
  })
})
