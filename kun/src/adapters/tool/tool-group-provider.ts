import type { CapabilityToolProvider } from './capability-registry.js'
import { canLoadToolGroups, GROUP_LOADER, GROUP_PROVIDER, groupIds, parseGroupIds } from '../../loop/tool-groups.js'

/** Read-only request for schema presentation. No registry access, arbitrary
 * arguments, privilege changes or nested dispatch. Only the next preparation
 * step knows which of the requested groups still have admitted tools. */
export function toolGroupProvider(): CapabilityToolProvider {
  return {
    id: GROUP_PROVIDER, kind: 'built-in', enabled: true, available: true,
    effects: { network: false, externalWrite: false, processExecution: false, guiAutomation: false },
    tools: [{
      name: GROUP_LOADER, toolKind: 'tool_call', sideEffect: 'read-only', policy: 'auto',
      shouldAdvertise: canLoadToolGroups,
      description: 'Request missing tool schemas for the next step. Batch relevant groups. Does not run tools or grant access. Use only returned native tools and follow their rules.',
      inputSchema: { type: 'object', required: ['groups'], additionalProperties: false,
        properties: { groups: { type: 'array', minItems: 1, maxItems: groupIds.length,
          items: { type: 'string', enum: groupIds } } } },
      execute: async args => {
        const requestedGroups = parseGroupIds(args.groups)
        if (!requestedGroups || Object.keys(args).some(key => key !== 'groups')) {
          return { isError: true, output: { error: 'Use only groups from the advertised index.' } }
        }
        return { output: { requestedGroups, status: 'requested' } }
      }
    }]
  }
}
