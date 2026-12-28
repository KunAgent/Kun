import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { inspectQuarantineTree } from '../../../../kun/src/shared/workspace-quarantine.js'
import { inspectReclaimCheckout, verifyRegistrationRestore, type ReclaimGitIdentity } from '../../../../kun/src/workspace-tasks/reclaim-git-identity.js'

import { spillIdentity, spillName } from './agent-outputs'

export type WorkspaceJournal = { name: string; seal: string } & (
  { identity: ReclaimGitIdentity; temporary?: never } | { temporary: true; identity?: never }
)

/** No old (unsealed), torn or subsequently modified entry may expire. */
export async function intactWorkspaceEntry(dir: string, journal?: WorkspaceJournal): Promise<boolean> {
  if (!journal?.seal || !journal.name || (!journal.temporary && !journal.identity)) return false
  try {
    const names = await readdir(dir)
    if (names.length !== 2 || !names.includes('manifest.json') || !names.includes('entry')) return false
    if (journal.temporary) return spillName.test(journal.name) && (await spillIdentity(join(dir, 'entry')))?.version === journal.seal
    const tree = await inspectQuarantineTree(join(dir, 'entry'), journal.name, (await lstat(dir, { bigint: true })).dev)
    return !tree.shared && tree.seal === journal.seal
  } catch { return false }
}

export async function verifyWorkspaceDestination(trash: string, dir: string, original: string, journal?: WorkspaceJournal, outputTemp?: string) {
  if (journal?.temporary) {
    if (!outputTemp || !spillName.test(journal.name) || original !== join(await realpath(outputTemp), journal.name)) {
      throw new Error('Temporary folder changed. Restore to another folder.')
    }
    return
  }
  const id = journal?.identity
  if (!journal || !id || !journal.name || basename(journal.name) !== journal.name || ['.', '..', '.git'].includes(journal.name)) {
    throw new Error('Workspace identity is unavailable. Restore to another folder.')
  }
  const worktreeRoot = join(dirname(dirname(await realpath(trash))), 'worktrees', 'tasks')
  if (journal.name === 'registration') {
    if (original !== id.gitDir || !await intactWorkspaceEntry(dir, journal)) throw new Error('Registration changed. Restore to another folder.')
    await verifyRegistrationRestore(id, worktreeRoot, join(dir, 'entry'))
    return
  }
  if (original !== join(id.path, journal.name) || (await inspectReclaimCheckout({
    ...id, isolation: 'worktree', sourceRoot: id.repositoryRoot, reclaimGitIdentity: id
  }, { worktreeRoot })).kind !== 'present') throw new Error('Workspace no longer exists. Restore to another folder.')
}
