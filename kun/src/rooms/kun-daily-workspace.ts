import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentIdentity } from '../contracts/agent-identities.js'
import type { Room } from '../contracts/rooms.js'
import { dailyChecks, type Finding } from './kun-daily-checks.js'
import { withPatrolGit } from './local-git-patrol.js'
import { roomFingerprint } from './room-fingerprint.js'

export type DailyWorkspace = { room: Room; agent: AgentIdentity; repo: string; root: string }
export type Inspection = { path: string; digest: string; findings: Finding[]; text: string }
const maxBytes = 96 * 1024
const eligible = (path: string) => /^[\p{L}\p{N}_./ @+()-]{1,210}\.(?:[cm]?[jt]sx?|json)$/u.test(path) &&
  !path.split('/').some(part => !part || part.startsWith('.') || part.endsWith(' ') || /^(?:node_modules|dist|build|vendor|coverage|generated|out|fixtures|snapshots|__snapshots__)$/i.test(part)) &&
  !/(?:secret|password|credential|token|private[-_]?key|api[-_]?key|lock\.json|\.min\.|\.generated\.|(?:^|\/)(?:tsconfig|jsconfig|settings|launch|tasks)[^/]*\.json$)/i.test(path)

export async function inspectDailyFile(root: string, path: string): Promise<Inspection | undefined> {
  if (!eligible(path)) return
  const file = join(root, path)
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes || await realpath(file) !== file) return
    const data = await readFile(file)
    if (data.length > maxBytes || data.includes(0)) return
    const text = data.toString('utf8')
    if (!Buffer.from(text).equals(data)) return
    return { path, digest: roomFingerprint(text), text, findings: await dailyChecks(path, text) }
  } catch { return undefined }
}

// Rotate the tracked sample on larger projects. Revisit pending findings and
// recent changes first. Don't persist snippets, file bodies or Git output.
export async function inspectDailyProject(target: DailyWorkspace, pending: string[], cursor: number, signal: AbortSignal) {
  const { room, agent, repo, root } = target
  const { tracked, changed } = await withPatrolGit(room, agent, repo, async git => {
    const tracked = (await git('ls-files', '--cached', '--deduplicate', '-z')).split('\0').filter(eligible)
    const changed = (await git('ls-files', '--modified', '--deduplicate', '-z')).split('\0').filter(eligible)
    return { tracked, changed }
  })
  const start = cursor % (tracked.length || 1)
  const paths = new Set([...pending.filter(p => tracked.includes(p)), ...changed.slice(0, 32)])
  let count = 0
  while (paths.size < 96 && count < tracked.length) paths.add(tracked[(start + count++) % tracked.length])
  const files: Array<{ path: string; digest: string; findings: Array<Omit<Finding, 'replacement'> & { repairable: boolean }> }> = []
  for (const path of paths) {
    signal.throwIfAborted()
    const file = await inspectDailyFile(root, path)
    if (file) files.push({ path, digest: file.digest,
      findings: file.findings.map(({ replacement, ...finding }) => ({ ...finding, repairable: replacement !== undefined })) })
  }
  return { files, cursor: (start + count) % (tracked.length || 1) }
}

// The index, HEAD and the exact bytes on disk must agree. This also rejects
// staged changes, smudge filters, executable files, unmerged paths and links.
export async function cleanDailyFile(target: DailyWorkspace, file: Inspection) {
  return withPatrolGit(target.room, target.agent, target.repo, async git => {
    const index = await git('--literal-pathspecs', 'ls-files', '--stage', '-z', '--', file.path)
    const oid = /^100644 ([0-9a-f]{40}|[0-9a-f]{64}) 0\t/.exec(index)?.[1]
    if (!oid || index !== `100644 ${oid} 0\t${file.path}\0`) return false
    const blob = createHash(oid.length === 40 ? 'sha1' : 'sha256')
      .update(`blob ${Buffer.byteLength(file.text)}\0`).update(file.text).digest('hex')
    return oid === blob && await git('--literal-pathspecs', 'ls-tree', '-z', 'HEAD', '--', file.path) === `100644 blob ${oid}\t${file.path}\0`
  })
}

// A short, non-yielding compare and replace, only inside the authorized room
// mutation lane. Never write through a link or truncate the original on error.
export function replaceDailyFile(root: string, before: Inspection, replacement: string) {
  if (!eligible(before.path) || Buffer.byteLength(replacement) > maxBytes) return false
  const file = join(root, before.path)
  const safe = () => {
    const info = lstatSync(file)
    if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes || (info.mode & 0o7111) !== 0 ||
        !(info.mode & 0o200) || realpathSync(file) !== file || !readFileSync(file).equals(Buffer.from(before.text))) return
    return info
  }
  const info = safe()
  if (!info) return false
  const tmp = `${file}.${randomUUID()}.tmp`
  let created = false
  try {
    writeFileSync(tmp, replacement, { mode: 0o600, flag: 'wx', flush: true })
    created = true
    chmodSync(tmp, info.mode & 0o777)
    const current = safe()
    if (!current || info.ino !== current.ino || info.dev !== current.dev || info.mode !== current.mode) return false
    renameSync(tmp, file)
    created = false
    return true
  } finally {
    if (created) unlinkSync(tmp)
  }
}
