import type { CapabilityToolProvider } from './capability-registry.js'
import { eligible } from '../../codemode/policy.js'

export function codeModeProvider(enabled: () => boolean | undefined = () => undefined): CapabilityToolProvider {
  return {
    id: 'code-mode', kind: 'built-in', enabled: true, available: true,
    effects: { network: false, processExecution: false, externalWrite: false, guiAutomation: false },
    tools: [{
      name: 'code_mode', toolKind: 'tool_call', sideEffect: 'read-only', policy: 'auto',
      shouldAdvertise: c => (enabled() ?? true) && eligible(c),
      description: 'Aggregate known workspace files. Prefer native single reads/precise searches; fast_context for discovery. Async JS body; await ≤20 calls, return compact plain JSON. Check truncated. No Node/network/writes. Read normally before editing.',
      inputSchema: { type: 'object', required: ['code'], additionalProperties: false,
        properties: { code: { type: 'string', minLength: 1, maxLength: 16384 } } },
      // Only the host can bind a step grant after its policy checks.
      execute: async () => ({ isError: true, output: { code: 'NOT_ALLOWED' } })
    }]
  }
}
