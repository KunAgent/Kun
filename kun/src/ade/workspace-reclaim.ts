import { isAbsolute, relative, sep } from 'node:path'
import { realpath } from 'node:fs/promises'
import type { DispatchRecord } from '../contracts/ade.js'
import type { ManagerRuntimeDeps } from './manager-runtime-deps.js'
import type { TerminalAgentRegistry } from '../services/terminal-agent-registry.js'
import type { TaskWorkspaceReclaimOccupancyProbe, TaskWorkspaceService } from '../workspace-tasks/task-workspace-service.js'

const OPEN_DISPATCH = new Set(['pending', 'delivering', 'uncertain', 'accepted'])
const ACTIVE_TURN = new Set(['queued', 'running'])

export function verifiedResearchDelivery(dispatch: DispatchRecord): { path: string; oid: string } | undefined {
  if (dispatch.state !== 'completed' || dispatch.outcome !== 'completed' || !dispatch.artifactPath ||
      dispatch.verdict?.status !== 'passed' || dispatch.verdict.checks.some((check) => check.status === 'failed')) return
  const receipt = [...dispatch.verdict.checks].reverse().find((check) => check.name === 'research-artifact-content-synced' &&
    check.source === 'host' && check.status === 'passed')?.detail
  const prefix = `${dispatch.artifactPath}\n`
  const oid = receipt?.startsWith(prefix) ? receipt.slice(prefix.length) : undefined
  if (oid && /^[a-f0-9]{64}$/.test(oid)) return { path: dispatch.artifactPath, oid }
}

export function workspaceContainsPath(root: string, candidate: string): boolean {
  if (!isAbsolute(root) || !isAbsolute(candidate)) return false
  const rel = relative(root, candidate)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

export async function workspaceMatchesPath(root: string, candidate?: string): Promise<boolean> {
  if (!candidate || !isAbsolute(candidate)) return false
  if (workspaceContainsPath(root, candidate)) return true
  try {
    return workspaceContainsPath(root, await realpath(candidate))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export function createAdeReclaimOccupancyProbe(deps: {
  teams: Pick<ManagerRuntimeDeps['teams'], 'list'>
  dispatches: Pick<ManagerRuntimeDeps['dispatches'], 'list'>
  races: Pick<NonNullable<ManagerRuntimeDeps['races']>, 'list'>
  threads: Pick<ManagerRuntimeDeps['threads'], 'get' | 'getMetadata' | 'listPage'>
  childRuns: Pick<ManagerRuntimeDeps['childRuns'], 'get' | 'list'>
  intents: Pick<NonNullable<ManagerRuntimeDeps['agentDispatchService']>, 'get'>
  terminals: Pick<TerminalAgentRegistry, 'list'>
  jobs: (workspacePath: string) => Promise<'idle' | 'in-use' | 'unknown'>
}): TaskWorkspaceReclaimOccupancyProbe {
  const readThread = (id: string) => deps.threads.getMetadata?.(id) ?? deps.threads.get(id)
  return async (record, automatic) => {
    try {
      // Top-level task threads remain resumable after integration. A quiet,
      // unarchived conversation is not a release of its checkout.
      if (automatic && !record.adeOwnership) {
        const owner = await readThread(record.ownerThreadId)
        if (!owner || owner.taskWorkspaceId !== record.workspaceId) return 'unknown'
        if (owner.status !== 'archived' || owner.pinned || owner.turns.some((turn) => ACTIVE_TURN.has(turn.status))) return 'in-use'
      }
      const [teams, terminals, children, jobs] = await Promise.all([
        deps.teams.list(true), deps.terminals.list(true), deps.childRuns.list(undefined, true), deps.jobs(record.path)
      ])
      if (jobs !== 'idle') return jobs
      for (const terminal of terminals) {
        if (terminal.mainState === 'closed') continue
        if (terminal.taskWorkspaceId === record.workspaceId || workspaceContainsPath(record.path, terminal.workspace.path)) return 'in-use'
        // Legacy terminals may have been opened through a symlink.
        const cwd = await realpath(terminal.workspace.path).catch(() => undefined)
        if (!cwd) return 'unknown'
        if (workspaceContainsPath(record.path, cwd)) return 'in-use'
      }
      let ownerFound = !record.adeOwnership
      for (const team of teams) {
        const workers = []
        for (const worker of team.workers) {
          if (worker.taskWorkspaceId === record.workspaceId ||
            await workspaceMatchesPath(record.path, worker.securitySnapshot.sandboxRoot)) workers.push(worker)
        }
        if (!workers.length) continue
        const ids = new Set(workers.map((worker) => worker.workerId))
        const [dispatches, races] = await Promise.all([deps.dispatches.list(team.teamId, true), deps.races.list(team.teamId, true)])
        const dispatchIds = new Set(dispatches.filter((entry) => ids.has(entry.workerId)).map((entry) => entry.dispatchId))
        if (races.some((race) => race.state !== 'decided' && race.contenders.some((entry) =>
          (entry.workerId && ids.has(entry.workerId)) || (entry.dispatchId && dispatchIds.has(entry.dispatchId))))) return 'in-use'
        for (const worker of workers) {
          if (worker.workerId === record.adeOwnership?.ownerId) ownerFound = true
          if (worker.control === 'user' || worker.state === 'detached') return 'in-use'
          const owned = dispatches.filter((dispatch) => dispatch.workerId === worker.workerId)
          if (owned.some((dispatch) => OPEN_DISPATCH.has(dispatch.state) ||
            (!worker.reviewOf && dispatch.state === 'completed' && dispatch.verdict?.status !== 'passed'))) return 'in-use'
          if (worker.dispatchIntentId) {
            const intent = await deps.intents.get(worker.dispatchIntentId)
            if (!intent) return 'unknown'
            if (intent.takenOver || !['completed', 'failed', 'cancelled'].includes(intent.state)) return 'in-use'
          }
          const [thread, child] = await Promise.all([readThread(worker.workerId), deps.childRuns.get(worker.workerId)])
          if (thread?.turns.some((turn) => ACTIVE_TURN.has(turn.status)) || (child && ACTIVE_TURN.has(child.status))) return 'in-use'
          if (!thread && !child && owned.some((dispatch) => dispatch.turnId)) return 'unknown'
          if (worker.state === 'active' && !worker.reviewOf &&
              (worker.workerId !== record.adeOwnership?.ownerId || !record.adeOwnership?.closedAt)) return 'in-use'
        }
      }
      if (!ownerFound) return 'unknown'
      for (const child of children) {
        if (ACTIVE_TURN.has(child.status) && (await workspaceMatchesPath(record.path, child.workspace) ||
          await workspaceMatchesPath(record.path, child.security?.sandboxRoot))) return 'in-use'
      }
      // An exact workspace query misses nested checkouts, aliases and additional roots.
      let cursor: string | undefined
      do {
        const page = await deps.threads.listPage?.({ includeArchived: true, includeSide: true, limit: 200, cursor })
        if (!page || (page.indexStatus && page.indexStatus.status !== 'ready')) return 'unknown'
        for (const summary of page.threads) {
          // The index summary may omit additional roots; inspect authoritative metadata.
          const thread = await readThread(summary.id)
          if (!thread) return 'unknown'
          if (!thread.turns.some((turn) => ACTIVE_TURN.has(turn.status))) continue
          if (thread.taskWorkspaceId === record.workspaceId) return 'in-use'
          for (const cwd of [thread.workspace, ...(thread.additionalWorkspaces ?? [])]) {
            if (await workspaceMatchesPath(record.path, cwd)) return 'in-use'
          }
        }
        if (!page.hasMore) break
        if (!page.nextCursor || page.nextCursor === cursor) return 'unknown'
        cursor = page.nextCursor
      } while (cursor)
      return 'idle'
    } catch {
      return 'unknown'
    }
  }
}

export async function withAdeWorkspacePathUse<T>(
  workspaces: Pick<TaskWorkspaceService, 'list' | 'withReclaimUse'>,
  cwd: string,
  operation: () => Promise<T>,
  workspaceId?: string,
  additionalPaths: readonly string[] = []
): Promise<T> {
  const records = workspaces.list()
  const owned = workspaceId ? records.find((entry) => entry.workspaceId === workspaceId) : undefined
  if (workspaceId && (!owned || !await workspaceMatchesPath(owned.path, cwd))) {
    throw new Error('Execution workspace is unavailable')
  }
  const paths = [cwd, ...additionalPaths]
  // Resolve aliases once; also match lexical paths for checkouts that have already disappeared.
  const canonicalPaths = await Promise.all(paths.map(async (path) => isAbsolute(path)
    ? realpath(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return path
        throw error
      }) : path))
  const matches = records.filter((entry) => entry === owned ||
    (entry.isolation === 'worktree' && entry.path !== entry.sourceRoot &&
      [...paths, ...canonicalPaths].some((path) => workspaceContainsPath(entry.path, path))))
  return matches.reduceRight<() => Promise<T>>((next, record) =>
    () => workspaces.withReclaimUse(record.workspaceId, next), operation)()
}

export function noteAdeWorkspaceClosure(
  workspaces: Partial<Pick<TaskWorkspaceService, 'get' | 'recordReclaimClosureEvidence' | 'noteReclaimClosure' | 'reevaluateReclaim'>> | undefined,
  workspaceId: string,
  workerId: string,
  evidence?: 'no-change' | { path: string; oid: string }
): Promise<void> {
  const ownership = workspaces?.get?.(workspaceId)?.adeOwnership
  if (ownership?.kind !== 'worker' || ownership.ownerId !== workerId) return Promise.resolve()
  return Promise.resolve().then(async () => {
    if (evidence) await workspaces?.recordReclaimClosureEvidence?.(workspaceId, evidence === 'no-change' ? undefined : evidence)
    await workspaces?.noteReclaimClosure?.(workspaceId)
  }).then(() => workspaces?.reevaluateReclaim?.(workspaceId))
    .then(() => undefined)
    .catch((error) => console.warn('[kun] ADE workspace closure recheck failed:', error))
}
