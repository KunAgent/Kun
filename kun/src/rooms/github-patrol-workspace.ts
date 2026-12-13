import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { PatrolRepository } from '../contracts/github-patrol.js'

/** Read only local config; never contact GitHub or pass remote contents to the task. */
export async function matchesPatrolWorkspace(root: string, repository: string): Promise<boolean> {
  try {
    const { stdout } = await promisify(execFile)('git', ['config', '--local', '--get', 'remote.origin.url'], {
      cwd: root, timeout: 3000, maxBuffer: 8192, windowsHide: true
    })
    const remote = stdout.trim()
    const scp = /^git@github\.com:(.+)$/i.exec(remote)
    const url = scp ? undefined : new URL(remote)
    if (url && (!['https:', 'ssh:'].includes(url.protocol) || url.host.toLowerCase() !== 'github.com' || url.search || url.hash)) return false
    const name = (scp?.[1] ?? url!.pathname.slice(1)).replace(/\.git$/i, '')
    return PatrolRepository.safeParse(name).success && name.toLowerCase() === repository.toLowerCase()
  } catch { return false }
}
