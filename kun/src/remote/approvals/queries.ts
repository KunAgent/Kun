import type { ServerRuntime } from '../../server/routes/server-runtime.js'
import { submitRemoteAnswer } from '../../server/routes/user-inputs.js'
import { codeInputEventId } from '../notifications/events.js'
import { RemoteNoEffect } from '../requests/rejections.js'
import { locateCodeInput, rememberAnswerPeer } from './locate-code-input.js'
import type { Envelope } from '../contracts.js'
import { directActivity } from '../../agents/agent-direct-service.js'
import { allowedThread } from '../authorization/thread-access.js'
import type { RemoteAgentConversations } from '../agents/conversations.js'
export class RemoteApprovalQueries {
  constructor(private runtime: ServerRuntime, private conversations: RemoteAgentConversations) {}
  async dispatch(envelope: Envelope, p: any): Promise<unknown> {
    const runtime = this.runtime, rooms = runtime.rooms!, method = envelope.call.method
    switch (method) {
      case 'approval.list': {
        if (p.notificationEventId) return locateCodeInput(runtime, p.threadId, p.notificationEventId, envelope)
        let threadId = p.threadId
        if (p.agentId) {
          const { room } = await this.conversations.conversation(p.agentId)
          const activity = await directActivity(rooms, room.id)
          threadId = activity.active?.threadId
          if (!threadId) return { approvals: [], inputs: [] }
        }
        if (!threadId) throw new Error('INVALID_TARGET')
        await allowedThread(runtime, threadId)
        return {
          approvals: runtime.approvalGate.pending(threadId),
          inputs: runtime.userInputGate.pending(threadId)
        }
      }
      case 'input.resolve': {
        const gate = runtime.userInputGate
        const pending = gate.get(p.inputId)
        if (!pending) throw new RemoteNoEffect('NOT_FOUND')
        const binding = p.notification
        const reply = await submitRemoteAnswer({
          inputId: p.inputId, answers: p.answers, gate, events: runtime.events,
          source: envelope.controllerKind === 'mobile' ? 'mobile' : 'remote',
          async check() {
            const thread = await allowedThread(runtime, pending.threadId)
            if (gate.get(p.inputId) !== pending || (binding && (thread.roomContext ||
              binding.threadId !== pending.threadId || binding.turnId !== pending.turnId ||
              binding.itemId !== pending.itemId || binding.eventId !== codeInputEventId(pending.threadId, p.inputId))))
              throw new RemoteNoEffect('REVISION_CONFLICT')
          }
        })
        if (reply.status === 400) throw new RemoteNoEffect('INVALID_REQUEST')
        if (reply.status === 404) throw new RemoteNoEffect('NOT_FOUND')
        if (reply.status !== 200) throw new Error('INPUT_NOT_CONFIRMED')
        rememberAnswerPeer(runtime, codeInputEventId(pending.threadId, pending.id), envelope)
        return { ...JSON.parse(reply.body), appliedAt: new Date().toISOString() }
      }
    }
  }
}
