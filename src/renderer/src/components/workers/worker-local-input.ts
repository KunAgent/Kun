import type { AgentProvider, NormalizedThread } from '../../agent/types'
import { confirmQueueAdmission } from '../../store/queue-admission-recovery'

type Admission = Awaited<ReturnType<AgentProvider['sendUserMessage']>>

/** Embedded sessions must not fall back to another composer's permissions. */
export type WorkerInputGuard = (
  action: 'send' | 'admit' | 'take-over' | 'hand-back' | 'upload' | 'stop' | 'detach' | 'answer',
  questionId?: string
) => Promise<Pick<NormalizedThread, 'approvalPolicy' | 'sandboxMode' | 'approvalReviewer'>>

/**
 * Worker input is addressed to the worker thread itself. Control is
 * acknowledged by the host before admission; a busy turn enters Kun's
 * durable queue. No active-thread or main composer state is involved.
 */
export async function sendWorkerLocalInput(input: {
  provider: AgentProvider
  workerId: string
  text: string
  attachmentIds: string[]
  clientRequestId: string
  wait?: (ms: number) => Promise<void>
  onControlAcquired?: () => void
  guard?: WorkerInputGuard
}): Promise<Admission & { retired?: boolean }> {
  if (!input.provider.controlTeamWorker) {
    throw new Error('Worker control is unavailable.')
  }
  if (input.guard) await input.guard('send')
  await input.provider.controlTeamWorker(input.workerId, 'take-over')
  input.onControlAcquired?.()
  return confirmQueueAdmission({
    provider: input.provider,
    threadId: input.workerId,
    clientRequestId: input.clientRequestId,
    ...(input.wait ? { wait: input.wait } : {}),
    send: async () => {
      // Control and queue retries can outlive the view that initiated them.
      const permissions = input.guard ? await input.guard('admit') : undefined
      return input.provider.sendUserMessage(input.workerId, input.text, {
        ...permissions,
        clientRequestId: input.clientRequestId,
        enqueueIfBusy: true,
        agentSurface: 'code',
        ...(input.attachmentIds.length ? { attachmentIds: input.attachmentIds } : {})
      })
    }
  })
}
