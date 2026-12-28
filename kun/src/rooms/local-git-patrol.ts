import { execFile } from 'node:child_process'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { devNull } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { AgentIdentity } from '../contracts/agent-identities.js'
import type { RoomReminder } from '../contracts/room-reminders.js'
import type { Room } from '../contracts/rooms.js'
import { resolveWorkbenchPolicy } from '../contracts/workbench-policy.js'
import { roomFingerprint } from './room-fingerprint.js'
import { RoomStoreConflictError } from './room-store.js'

const exec = promisify(execFile)
const unavailable = '本地仓库巡检不可用。请检查项目连接、Git 和读取权限；请直接连接仓库根目录。'
const label = (name: string) => name.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 120) || 'Git'

// Never search parents or follow an arbitrary gitfile. A linked worktree must have
// a matching registration and backlink inside the main repository's metadata.
async function metadata(root: string) {
  const marker = join(root, '.git')
  const entry = await lstat(marker)
  if (entry.isDirectory()) return marker
  if (!entry.isFile() || entry.size > 8192) throw new Error()
  const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(await readFile(marker, 'utf8'))
  if (!match) throw new Error()
  const dir = resolve(root, match[1])
  const common = dirname(dirname(dir))
  if (basename(dirname(dir)) !== 'worktrees' || basename(common) !== '.git' || await realpath(dir) !== dir) throw new Error()
  for (const [name, target] of [['gitdir', marker], ['commondir', common]]) {
    const path = join(dir, name)
    const file = await lstat(path)
    if (!file.isFile() || file.size > 8192 || resolve(dir, (await readFile(path, 'utf8')).trimEnd()) !== target) throw new Error()
  }
  return dir
}

export async function localGitBinding(room: Room, agent: AgentIdentity) {
  const root = room.privateWorkspace
  if (!root || !isAbsolute(root) || room.conversationKind !== 'user_agent' || room.deletedAt || room.archivedAt ||
      agent.archivedAt || agent.executor || resolveWorkbenchPolicy(agent.workbench).code === 'off' ||
      !room.members.some(m => m.id === room.defaultMemberId && m.enabled && !m.removedAt && m.participantAgentId === agent.id) ||
      (agent.allowedRepositoryRoots && !agent.allowedRepositoryRoots.includes(root)) || await realpath(root) !== root) throw new Error()
  const dir = await metadata(root)
  const info = await lstat(dir, { bigint: true })
  const id = roomFingerprint([root, dir, String(info.dev), String(info.ino)])
  return { root, dir, id, name: label(basename(root)) }
}

/** Parse porcelain v2 -z. Paths influence deduplication, but never enter the chat or schedule. */
export function gitSummary(output: string) {
  let head = '', branch = '', ahead = 0, behind = 0, upstream = false
  let staged = 0, unstaged = 0, untracked = 0, conflicts = 0
  for (const line of output.split('\0')) {
    if (!line) continue
    if (line.startsWith('# branch.oid ')) head = line.slice(13)
    else if (line.startsWith('# branch.head ')) branch = line.slice(14)
    else if (line.startsWith('# branch.upstream ')) upstream = true
    else if (line.startsWith('# branch.ab ')) {
      const counts = /^# branch\.ab \+(\d+) -(\d+)$/.exec(line)
      if (!counts) throw new Error()
      ahead = Number(counts[1]); behind = Number(counts[2])
    } else if (line.startsWith('1 ')) {
      if (line[2] !== '.') staged++
      if (line[3] !== '.') unstaged++
    } else if (line.startsWith('u ')) conflicts++
    else if (line.startsWith('? ')) untracked++
    else if (!line.startsWith('# ')) throw new Error()
  }
  if (!head || !branch || !output.endsWith('\0')) throw new Error()
  const dirty = Boolean(staged || unstaged || untracked || conflicts || ahead || behind || branch === '(detached)')
  const summary = [`${label(branch)} · ${head === '(initial)' ? '尚无提交' : head.slice(0, 8)}`,
    `冲突 ${conflicts} · 已暂存 ${staged} · 未暂存 ${unstaged} · 未跟踪 ${untracked}`,
    upstream ? `相对本地上游记录：领先 ${ahead} · 落后 ${behind}` : '未配置上游或上游记录不可用'].join('\n')
  return { dirty, summary, fingerprint: roomFingerprint(output) }
}

export type PatrolGit = (...args: string[]) => Promise<string>
export async function withPatrolGit<T>(room: Room, agent: AgentIdentity, expectedId: string | undefined,
  inspect: (git: PatrolGit, id: string, name: string) => Promise<T>) {
  try {
    const { root, dir, id, name } = await localGitBinding(room, agent)
    if (expectedId && id !== expectedId) throw new Error()
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key)))
    Object.assign(env, { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_NO_REPLACE_OBJECTS: '1', LC_ALL: 'C' })
    const signal = AbortSignal.timeout(5000)
    const git = async (...args: string[]) => {
      const result = await exec('git', ['--no-optional-locks', '--no-pager', `--git-dir=${dir}`, `--work-tree=${root}`,
        '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${devNull}`, '-c', 'core.untrackedCache=false', ...args],
      { cwd: root, env, signal, maxBuffer: 4 * 1024 * 1024, windowsHide: true })
      if (result.stderr.trim()) throw new Error()
      return result.stdout
    }
    // A status read can run clean/process drivers. Refuse such repository config rather than execute it.
    const keys = await git('config', '--name-only', '--list', '-z')
    if (keys.split('\0').some(key => /^filter\..+\.(clean|process)$/i.test(key))) {
      throw new RoomStoreConflictError('该仓库配置了外部 Git 过滤器，已跳过自动巡检以避免运行本地程序。')
    }
    const result = await inspect(git, id, name)
    if ((await localGitBinding(room, agent)).id !== id) throw new Error()
    return result
  } catch (error) {
    if (error instanceof RoomStoreConflictError) throw error
    throw new RoomStoreConflictError(unavailable)
  }
}

export async function inspectLocalGit(room: Room, agent: AgentIdentity, expectedId?: string) {
  return withPatrolGit(room, agent, expectedId, async (git, id, name) => {
    const result = gitSummary(await git('status', '--porcelain=v2', '--branch', '--ahead-behind', '-z',
      '--no-renames', '--ignore-submodules=all', '--untracked-files=all'))
    return { id, name, ...result }
  })
}

export async function checkLocalGit(room: Room, agent: AgentIdentity, reminder: RoomReminder) {
  const previous = reminder.repository!
  try {
    const current = await inspectLocalGit(room, agent, previous.id)
    const changed = previous.fingerprint !== current.fingerprint
    const recovered = previous.unavailable || (previous.dirty && !current.dirty)
    const notify = recovered || changed || (!reminder.occurrence && current.dirty)
    const status = recovered ? 'recovered' : notify ? 'alert' : current.dirty ? 'unchanged' : 'clear'
    const title = previous.unavailable ? '巡检恢复' : recovered ? '状态恢复' : '仓库动态'
    return { status, repository: current, body: notify ? `${title} · ${current.name}\n${current.summary}` : undefined,
      lastFinding: undefined } as const
  } catch (error) {
    const reason = error instanceof RoomStoreConflictError ? error.message : unavailable
    return { status: 'unavailable', repository: { ...previous, unavailable: true }, lastFinding: undefined,
      body: previous.unavailable ? undefined : `本地仓库 · ${previous.name}\n${reason}` } as const
  }
}
