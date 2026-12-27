import type { AgentRoster } from './agent-roster.js'

const MAX_OWNED_ROLES = 12

export type DelegationContextRequest = {
  threadId: string
  workspace?: string
  surface?: 'code' | 'write' | 'design'
  toolNames?: ReadonlySet<string>
}

/** Responsibility hints only. The step's tool guidance owns dispatch decisions. */
export function createDelegationContext(input: {
  roster: Pick<AgentRoster, 'list'>
  enabled: () => boolean
}): (request: DelegationContextRequest) => Promise<string | undefined> {
  return async ({ workspace, surface, toolNames }) => {
    const delegate = !toolNames || toolNames.has('delegate_task')
    const worker = !toolNames || toolNames.has('worker_create') || toolNames.has('worker_create_batch')
    if (!input.enabled() || (!delegate && !worker)) return undefined
    const owned = (await input.roster.list({
      ...(workspace ? { workspace } : {}),
      surface: surface ?? 'code'
    })).filter(entry => entry.owns && entry.mode !== 'primary' && (
      (delegate && entry.lanes.delegate.state !== 'blocked') ||
      (worker && entry.lanes.worker.state !== 'blocked')
    ))
    if (!owned.length) return undefined
    const listed = owned.slice(0, MAX_OWNED_ROLES)
    return [
      'Role responsibilities (by id; hints only, not dispatch instructions):',
      ...listed.map(entry => `- ${entry.id}: ${entry.owns}`),
      ...(owned.length > listed.length ? [`- …and ${owned.length - listed.length} more.`] : [])
    ].join('\n')
  }
}
