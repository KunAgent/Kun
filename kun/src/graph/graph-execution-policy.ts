import type { GraphRunV1 } from '../contracts/graph.js'
import type { SteeringQueue } from '../loop/steering-queue.js'
import { toolAllowed, turnExecutionPolicy } from '../loop/turn-execution-policy.js'
import type { SessionStore } from '../ports/session-store.js'
import type { ThreadStore } from '../ports/thread-store.js'
import { delegationRestriction } from '../shared/ultra-routing.js'
import type { GraphParentAuthority } from './graph-assignment.js'
import { GraphRunConflictError } from './graph-run-store.js'
import type { GraphSchedulerOptions } from './graph-scheduler-types.js'
import { notRunChecks } from './graph-worker-result-finalizer.js'

type Source = Pick<GraphRunV1, 'threadId' | 'sourceTurnId'>

/** The Lead is not the only caller: retries, recovery and host checks can run
 * while it is parked. Consult its canonical user history at admission time. */
export class GraphExecutionPolicy {
  constructor(private readonly deps: {
    threadStore: Pick<ThreadStore, 'get'>
    sessionStore?: Pick<SessionStore, 'loadItems'>
    steering?: Pick<SteeringQueue, 'peek'>
  }) {}

  private async read({ threadId, sourceTurnId }: Source) {
    const thread = await this.deps.threadStore.get(threadId)
    const turn = thread?.turns.find(t => t.id === sourceTurnId)
    if (!turn || turn.orchestration !== 'graph') return
    const history = await this.deps.sessionStore?.loadItems(threadId) ?? turn.items
    return turnExecutionPolicy(turn, history, this.deps.steering?.peek(sourceTurnId))
  }

  async canDelegate(source: Source, action?: 'retry'): Promise<boolean> {
    const policy = await this.read(source)
    return !!policy && !delegationRestriction(policy) && (action !== 'retry' || policy.allowRetries)
  }

  async assertDispatch(source: Source, action?: 'retry') {
    const policy = await this.read(source)
    if (!policy || delegationRestriction(policy)) throw new GraphRunConflictError('Graph delegation disabled for this turn')
    if (action === 'retry' && !policy.allowRetries) throw new GraphRunConflictError('Graph retries disabled for this turn')
  }

  async workerAuthority(run: GraphRunV1, parent: GraphParentAuthority): Promise<GraphParentAuthority> {
    const policy = await this.read(run)
    if (!policy || delegationRestriction(policy)) throw new GraphRunConflictError('Graph delegation disabled for this turn')
    // Workers receive tool names, not argument predicates. Do not forward an
    // unrestricted command executor when a test ban cannot be represented.
    const worker = { ...policy, allowShell: policy.allowShell && policy.allowTests }
    const blocked = parent.allowedTools.filter(name => !toolAllowed(worker, { name }))
    return {
      ...parent,
      allowedTools: parent.allowedTools.filter(name => !blocked.includes(name)),
      blockedTools: [...new Set([...parent.blockedTools, ...blocked])],
      ...(!worker.allowEdits ? { sandboxMode: 'read-only' as const, writeScopes: [] } : {})
    }
  }

  guardChecks(verify: NonNullable<GraphSchedulerOptions['verifyChecks']>): typeof verify {
    return async input => {
      if (!input.checkNames.length) return []
      const policy = await this.read(input.run)
      if (!policy || !toolAllowed(policy, { name: 'verify_changes' })) {
        return notRunChecks(input.checkNames, 'The source turn does not allow automated checks.')
      }
      return verify(input)
    }
  }
}
