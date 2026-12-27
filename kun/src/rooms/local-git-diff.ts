import { devNull } from 'node:os'
import type { AgentIdentity } from '../contracts/agent-identities.js'
import type { RoomReminder } from '../contracts/room-reminders.js'
import type { Room } from '../contracts/rooms.js'
import { redactSecretText } from '../config/secret-redaction.js'
import { type PatrolGit, withPatrolGit } from './local-git-patrol.js'
import { roomFingerprint } from './room-fingerprint.js'

export type Review = NonNullable<RoomReminder['gitReview']>
export type SourcePatch = { path: string; diff: string }
const source = /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|swift|rb|php|cs|cpp|cc|c|h|hpp|vue|svelte|dart|scala|lua|sh|sql)$/i
const excluded = /(?:^|\/)(?:\.|node_modules\/|vendor\/|build\/|dist\/|generated\/)|(?:secret|password|passwd|credential|api[-_]?key|token|private[-_]?key|\.min\.|\.generated\.)/i
const sensitive = /BEGIN [A-Z ]*PRIVATE KEY|(?:gh[pousr]_|github_pat_|sk-|AKIA|xox[baprs]-)[\w-]{12,}|[A-Za-z0-9_+/=-]{48,}|(?:password|secret|token|api[-_]?key|authorization)\s*['"]?\s*[:=]|:\/\/[^\s/]+:[^\s/]+@/i

async function position(git: PatrolGit) {
  const status = await git('status', '--porcelain=v2', '--branch', '-z', '--no-renames', '--ignore-submodules=all', '-uno')
  const head = /^# branch\.oid ([a-f0-9]{40}|[a-f0-9]{64}|\(initial\))\0/.exec(status)?.[1]
  const branch = /\0# branch\.head ([^\0]+)\0/.exec(status)?.[1]
  if (!head || !branch) throw new Error()
  return { head: head === '(initial)' ? 'initial' : head, branch: roomFingerprint(branch), conflict: status.includes('\0u ') }
}

// Compare the tracked working tree to a commit, never reading untracked files or running diff drivers.
async function changes(git: PatrolGit, head: string) {
  // Git knows its empty tree even before the first commit. No -w: never create objects.
  const tree = head === 'initial' ? (await git('hash-object', '-t', 'tree', devNull)).trim() : head
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)) throw new Error()
  const args = ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
    '--ignore-submodules=all', '--diff-filter=AMD', tree]
  const raw = (await git(...args, '--raw', '-z', '--')).split('\0')
  const files: SourcePatch[] = []
  let remaining = 24000, skipped = 0
  for (let i = 0; i < raw.length - 1; i += 2) {
    const path = raw[i + 1]
    if (!source.test(path)) continue
    if (!/^:(?:100644|100755|000000) (?:100644|100755|000000) /.test(raw[i]) || excluded.test(path) ||
        !/^[\p{L}\p{N}_./ @+()-]{1,220}$/u.test(path) || files.length >= 12 || remaining <= 0) { skipped++; continue }
    const text = await git(...args, '--unified=2', '--', path)
    const start = text.indexOf('\n@@ ')
    if (start < 0) { skipped++; continue }
    // Drop custom hunk headings, object ids and repository-controlled diff prefixes.
    const diff = text.slice(start + 1).replace(/^(@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@).*$/gm, '$1')
    if (diff.length > remaining || diff.includes('\0') || sensitive.test(diff) || redactSecretText(diff) !== diff) { skipped++; continue }
    files.push({ path, diff }); remaining -= diff.length
  }
  return { files, skipped, hash: roomFingerprint(files) }
}

/** Only the cursor is durable. Commit after a reviewed working-tree edit must not wake twice. */
export async function reviewDiff(room: Room, agent: AgentIdentity, id: string, previous?: Review) {
  return withPatrolGit(room, agent, id, async git => {
    const { head, branch, conflict } = await position(git)
    if (conflict) throw new Error()
    const switched = previous && previous.branch !== branch
    const base = !previous || switched ? head : previous.head
    const delta = await changes(git, base)
    const current = base === head ? delta : await changes(git, head)
    const end = await position(git)
    if (end.head !== head || end.branch !== branch || end.conflict) throw new Error()
    const cursor = { head, branch, patch: current.hash }
    const files = delta.hash === previous?.patch ? [] : delta.files
    return { cursor, files, skipped: delta.skipped, switched }
  })
}
