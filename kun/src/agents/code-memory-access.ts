import { basename } from 'node:path'
import { KUN_DEFAULT_AGENT_ID } from '../contracts/agent-identities.js'
import type { Room } from '../contracts/rooms.js'
import type { ThreadRecord } from '../contracts/threads.js'
import { isBoundGmailSensitiveHistory } from '../gmail/thread-data-state.js'
import { normalizeCodeProject } from '../memory/agent-memory-scope.js'
import { MemoryNotFoundError } from '../memory/memory-not-found-error.js'
import type { RoomRuntime } from '../rooms/room-runtime.js'
import { RoomStoreConflictError } from '../rooms/room-store.js'
import { pathWithin } from '../workbench-bridge/directory.js'
import { agentStableId } from './agent-identity-service.js'
import type { AgentMemoryService } from './agent-memory-service.js'
import { safeCodeLabel } from './code-memory-extract.js'

// Approval can run after a restart, before anyone has opened the import picker.
const runtimes = new WeakMap<AgentMemoryService, RoomRuntime>()
export function bindCodeMemoryRuntime(rooms: RoomRuntime) {
  if (rooms.agentMemory.agents !== rooms.agents || rooms.agents.store !== rooms.deps.store || runtimes.has(rooms.agentMemory)) {
    throw new Error('invalid Code memory runtime binding')
  }
  runtimes.set(rooms.agentMemory, rooms)
}
export function unbindCodeMemoryRuntime(rooms: RoomRuntime) { runtimes.delete(rooms.agentMemory) }
export function codeMemoryRuntime(service: AgentMemoryService) {
  const rooms = runtimes.get(service)
  if (!rooms || rooms.agentMemory !== service) throw new MemoryNotFoundError()
  return rooms
}

export async function privateCodeRoom(rooms: RoomRuntime, agentId: string, conversationId: string) {
  if (agentId !== KUN_DEFAULT_AGENT_ID || codeMemoryRuntime(rooms.agentMemory) !== rooms) throw new MemoryNotFoundError()
  const row = await rooms.deps.store.get<Room>('room', conversationId)
  const room = row?.value, member = room?.members[0]
  if (!row || !room || room.id !== conversationId || room.conversationKind !== 'user_agent' || room.archivedAt || room.deletedAt ||
    room.members.length !== 1 || !member?.enabled || member.removedAt || member.participantAgentId !== agentId) {
    throw new MemoryNotFoundError()
  }
  return row
}

export async function codeAccess(rooms: RoomRuntime, agentId: string, conversationId: string) {
  const room = await privateCodeRoom(rooms, agentId, conversationId)
  const agent = await rooms.agents.active(agentId)
  const scope = await rooms.workbench.agentScope(agentId)
  if (agent.executor || !agent.memory.captureEnabled || scope.policy.code === 'off' ||
    !(await rooms.agents.features()).identities || !await rooms.agentMemory.available()) {
    throw new RoomStoreConflictError('Code memory capture is disabled')
  }
  // A historical thread is never itself a directory grant. The desktop persists
  // canonical roots; do not follow a replacement symlink to a different project.
  const projects = new Map<string, string>()
  for (const root of (await rooms.workbench.directory.get()).codeProjects) {
    const project = normalizeCodeProject(root)
    if (!project || (scope.allowedRoots && !scope.allowedRoots.some((path) => pathWithin(path, project)))) continue
    if (normalizeCodeProject(await rooms.workbench.resolveDirectory(project)) !== project) continue
    projects.set(agentStableId('code-project', project), project)
  }
  return { projects, room, agent }
}

export function codeProject(projects: Map<string, string>, id: string) {
  const root = projects.get(id)
  if (!root) throw new MemoryNotFoundError()
  return root
}

function eligible(thread: ThreadRecord, root: string) {
  return thread.agentSurface === 'code' && thread.mode === 'agent' && thread.status === 'idle' &&
    thread.relation === 'primary' && thread.workspaceMode !== 'ade' && !thread.taskWorkspaceId &&
    !thread.roomContext && !thread.executionUnit && !thread.workbenchOrigin && !thread.ownerExtensionId &&
    !thread.historyRefId && !thread.parentThreadId && !thread.forkedFromThreadId && !thread.remoteFork &&
    !thread.additionalWorkspaces?.length && !thread.queueControl && (!thread.goal || thread.goal.status === 'complete') &&
    normalizeCodeProject(thread.workspace) === root && thread.turns.at(-1)?.status === 'completed' &&
    !thread.turns.some((turn) => turn.status === 'queued' || turn.status === 'running' || turn.admissionPending ||
      turn.imContext || turn.clientSurface === 'im')
}

export async function readCodeThread(rooms: RoomRuntime, root: string, id: string) {
  const store = rooms.deps.threadStore
  if (store.getMetadata) {
    const metadata = await store.getMetadata(id)
    if (!metadata || metadata.id !== id || !eligible(metadata, root)) throw new MemoryNotFoundError()
  }
  if (await isBoundGmailSensitiveHistory(store, id)) throw new MemoryNotFoundError()
  const thread = await store.get(id)
  if (!thread || thread.id !== id || !eligible(thread, root) ||
    await isBoundGmailSensitiveHistory(store, id, thread.turns.flatMap(turn => turn.items))) throw new MemoryNotFoundError()
  return thread
}

export async function codePicker(rooms: RoomRuntime, roots: Map<string, string>, since: number) {
  const projects = [...roots].map(([id, root]) => ({ id, name: safeCodeLabel(basename(root), 'Code') }))
  const byRoot = new Map([...roots].map(([id, root]) => [root, id]))
  const store = rooms.deps.threadStore
  const threads = []
  let cursor: string | undefined
  do {
    const options = { workspaceMode: 'code' as const, limit: 100, cursor }
    const page = store.listPage ? await store.listPage(options) : { threads: await store.list({ ...options, limit: 2000 }), nextCursor: undefined }
    for (const summary of page.threads) {
      const root = normalizeCodeProject(summary.workspace), projectId = root && byRoot.get(root)
      if (!root || !projectId || summary.status !== 'idle' || !(Date.parse(summary.updatedAt) >= since)) continue
      const thread = await (store.getMetadata?.(summary.id) ?? store.get(summary.id))
      if (!thread || thread.id !== summary.id || !eligible(thread, root) || !(Date.parse(thread.updatedAt) >= since)) continue
      if (await isBoundGmailSensitiveHistory(store, thread.id)) continue
      threads.push({ id: thread.id, title: safeCodeLabel(thread.title, 'Code'), projectId, updatedAt: thread.updatedAt })
    }
    cursor = page.nextCursor
  } while (cursor)
  return { projects, threads }
}
