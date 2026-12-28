import { MemoryScope } from '../contracts/memory.js'
import type { ToolHostContext } from './tool-host.js'

type Policy = NonNullable<ToolHostContext['memoryPolicy']>

/** Only enabled/scopes cross into a tool context, never the store or its other settings. */
export function intersectMemoryPolicy(config: Policy, caller: Policy) {
  const scopes = MemoryScope.options.filter(scope =>
    (config.scopes === undefined || config.scopes.includes(scope)) &&
    (caller.scopes === undefined || caller.scopes.includes(scope)))
  return { enabled: config.enabled === true && caller.enabled === true && scopes.length > 0, scopes }
}

/** Do not fall back to a private config or infer grants from store availability. */
export function storeMemoryPolicy(store: { memoryToolPolicy?(): Policy } | undefined): Policy {
  const source = store?.memoryToolPolicy?.()
  if (!source || !Array.isArray(source.scopes)) return { enabled: false, scopes: [] }
  return intersectMemoryPolicy(source, { enabled: true })
}

export function contextMemoryPolicy(deps: { memoryEnabled: boolean; memoryScopes?: readonly string[] }, caller?: Policy): Policy {
  const config = { enabled: deps.memoryEnabled, scopes: deps.memoryScopes }
  if (config.scopes === undefined && !caller) return { enabled: config.enabled }
  return intersectMemoryPolicy(config, caller ?? { enabled: true })
}
