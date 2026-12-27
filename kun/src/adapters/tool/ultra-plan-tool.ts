import { z } from 'zod'
import { UltraPlan } from '../../contracts/ultra-plan.js'
import { parseUltraPlan } from '../../loop/ultra-planning.js'
import { LocalToolHost } from './local-tool-host-core.js'

const inputSchema = z.toJSONSchema(UltraPlan, { io: 'input', target: 'draft-07', reused: 'inline' }) as Record<string, unknown>
delete inputSchema.$schema

/** Proposal only. The next runtime decision rechecks the live catalog, policy and ledger. */
export const ultraPlanTool = LocalToolHost.defineTool({
  name: 'ultra_plan', inputSchema, toolKind: 'tool_call', sideEffect: 'read-only', policy: 'auto',
  description: 'Propose a new Ultra strategy, not a dispatch. For parallel_research supply disjoint read-only investigations with short titles, relative repository paths and checkable acceptance criteria. For parallel_implementation propose one to six independent implementation goals with disjoint write scopes and observable acceptance, only on an explicit implementation request with low uncertainty, low risk and confidence >= 0.8. Use [] for direct or explore. No secrets, code, reasoning traces or repeated scopes.',
  shouldAdvertise: context => context.ultraPlanning === true && context.threadMode === 'agent' &&
    !context.guiPlan && !context.fastContext && !context.imContext && !context.executionUnitKind &&
    context.orchestration !== 'graph' && context.approvalPolicy !== 'never',
  execute: async args => {
    const plan = parseUltraPlan(args)
    return plan ? { output: { status: 'proposed', strategy: plan.strategy, tasks: plan.tasks.length } }
      : { isError: true, output: { error: 'Invalid Ultra proposal. Use bounded relative paths, distinct scopes and safe public criteria; otherwise continue in the parent.' } }
  }
})
