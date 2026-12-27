import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { WorkspaceDetail } from '../../../shared/workspace-cleanup'
import type { WorkspaceAction, WorkspaceCleanupHost, WorkspacePass } from './workspaces'

const day = 86_400_000
// Only OutputAccumulator's foreground spills. Background sessions, room evidence,
// content-addressed artifacts and arbitrary *.log files are not owned here.
export const spillName = /^kun-bash-[a-f0-9]{16}\.log$/

export async function spillIdentity(path: string) {
  const s = await lstat(path, { bigint: true })
  if (!s.isFile() || s.nlink !== 1n || !s.size || (process.getuid &&
      (s.uid !== BigInt(process.getuid()) || (s.mode & 0o777n) !== 0o600n))) return
  // Don't read potentially multi-GiB command output into the main process.
  const seal = createHash('sha256').update(`${s.dev}:${s.ino}:${s.mode}:${s.size}:${s.mtimeNs}:${s.birthtimeNs}`).digest('hex')
  return { seal, version: `${seal}:${s.ctimeNs}`, bytes: Number(s.blocks * 512n || s.size), updated: Number(s.mtimeMs) }
}

async function quarantine(root: string, source: string, name: string, now: number,
  file: NonNullable<Awaited<ReturnType<typeof spillIdentity>>>, current: () => boolean) {
  const home = await realpath(dirname(dirname(root)))
  const trash = join(home, 'trash', 'storage-cleanup')
  for (const dir of [dirname(trash), trash]) {
    await mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
    if (await realpath(dir) !== dir) throw new Error('Unexpected trash destination')
  }
  const runId = `workspace-${randomUUID()}`
  const dir = join(trash, runId)
  await mkdir(dir, { mode: 0o700 })
  const pending = join(dir, 'manifest.pending')
  const target = join(dir, 'entry')
  const manifest = {
    runId, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 7 * day).toISOString(),
    workspace: { temporary: true, name, seal: file.seal },
    entries: [{ original: source, stored: 'entry', bytes: file.bytes }]
  }
  await writeFile(pending, JSON.stringify(manifest), { flag: 'wx', mode: 0o600 })
  if (await realpath(source) !== source || (await spillIdentity(source))?.version !== file.version || !current()) return false
  await rename(source, target) // EXDEV must fail closed, never copy and then unlink a changing log.
  const moved = await spillIdentity(target)
  if (!moved || moved.seal !== file.seal) return false // pending keeps even a replaced file recoverable
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...manifest,
    workspace: { ...manifest.workspace, seal: moved.version } }), { flag: 'wx', mode: 0o600 })
  // Pending takes precedence until the post-move journal is complete.
  await unlink(pending)
  return true
}

/** No schedule or pressure route can enter this pass. Only a reviewed opaque
 * action can authorize a move, and the desktop must still be idle. */
export async function inspectAgentOutputs(root: string, host: WorkspaceCleanupHost, cutoff: number, now: number,
  details: WorkspaceDetail[], actions?: Map<string, WorkspaceAction>, sweep?: WorkspacePass) {
  if (!host.outputTemp || (!actions && sweep?.mode !== 'manual')) return
  const temp = await realpath(host.outputTemp).catch(() => null)
  if (!temp) return
  const names = sweep ? [...(sweep.selected?.keys() ?? [])].filter(key => key.startsWith('temp:')).map(key => key.slice(5))
    : await readdir(temp).catch(() => [] as string[])
  for (const name of names) {
    if (!spillName.test(name)) continue
    const path = join(temp, name)
    const file = await spillIdentity(path).catch(() => undefined)
    if (!file || file.updated > cutoff) continue
    const key = `temp:${name}`
    if (actions) {
      const actionId = randomUUID()
      actions.set(actionId, { key, version: file.version })
      details.push({ workspaceId: key, title: name, path, updatedAt: new Date(file.updated).toISOString(),
        bytes: file.bytes, verdict: 'review', reason: 'agentOutput', actionId })
    } else if (sweep && sweep.selected?.get(key) === file.version && sweep.canReclaim()) {
      const protectedFiles = await host.protection()
      if (!protectedFiles) { sweep.issue('unavailable'); break }
      if (protectedFiles.paths.includes(path)) { sweep.issue('active'); continue }
      if (await quarantine(root, path, name, now, file, sweep.canReclaim)) sweep.onReclaimed(file.bytes, true)
      else sweep.issue('changed')
    }
  }
}
