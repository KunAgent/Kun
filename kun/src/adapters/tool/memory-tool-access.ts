import type { MemoryStore } from '../../memory/memory-store.js'
import { memoryInScope } from '../../memory/memory-ranking.js'
import { resolveMemoryProjectAccess } from '../../memory/memory-project-identity.js'
import { intersectMemoryPolicy, storeMemoryPolicy } from '../../ports/memory-tool-policy.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { LocalToolHost } from './local-tool-host.js'
import type { LocalTool } from './local-tool-host-types.js'

type ScopedContext = ToolHostContext & { memoryPolicy: ReturnType<typeof intersectMemoryPolicy> }
type Definition = Omit<Parameters<typeof LocalToolHost.defineTool>[0], 'shouldAdvertise' | 'execute'> & {
  execute(args: Record<string, unknown>, context: ScopedContext): ReturnType<LocalTool['execute']>
}

/** Re-evaluate on direct execution as well as discovery: catalogs can outlive a policy change. */
export function defineMemoryTool(store: MemoryStore, tool: Definition): LocalTool {
  const policy = (context: ToolHostContext) => intersectMemoryPolicy(
    storeMemoryPolicy(store), context.memoryPolicy ?? { enabled: false }
  )
  return LocalToolHost.defineTool({
    ...tool,
    shouldAdvertise: context => policy(context).enabled,
    execute: async (args, context) => {
      const memoryPolicy = policy(context)
      if (!memoryPolicy.enabled) return { output: { error: 'memory is disabled' }, isError: true }
      return tool.execute(args, { ...context, memoryPolicy })
    }
  })
}

/** Visibility is independent of lifecycle: disabling, re-enabling and forgetting need different states. */
export async function scopedMemory(store: MemoryStore, id: string, context: ScopedContext) {
  const access = await resolveMemoryProjectAccess({ workspace: context.workspace })
  const record = await store.getById?.(id, access).catch(() => undefined)
  return record?.id === id && memoryInScope(record, access, context.memoryPolicy.scopes) ? record : undefined
}
