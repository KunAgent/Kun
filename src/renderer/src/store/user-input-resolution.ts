import type { ChatBlock, UserInputStatusPayload } from '../agent/types'
import { isRemoteAnswer } from '../agent/user-input-receipt'

type Input = Extract<ChatBlock, { kind: 'user_input' }>

/** A replay may be sparse; never replace an accepted answer with a stale gate or a local draft. */
export function reconcileUserInput(current: Input, incoming: Input): Input {
  if (!isRemoteAnswer(current)) return incoming
  if (incoming.status !== 'submitted') return current
  return {
    ...incoming,
    live: false,
    answeredBy: incoming.answeredBy ?? current.answeredBy,
    answeredAt: incoming.answeredAt ?? current.answeredAt,
    answers: incoming.answers?.length ? incoming.answers : current.answers
  }
}

export function resolveUserInputBlocks(blocks: ChatBlock[], event: UserInputStatusPayload): ChatBlock[] {
  // Explicit gate identity wins. Older events carried only an item or gate ID.
  const itemIndex = blocks.findIndex(block => block.kind === 'user_input' && block.id === event.itemId)
  const index = !event.requestId && itemIndex >= 0 ? itemIndex : blocks.findIndex(block =>
    block.kind === 'user_input' && block.requestId === (event.requestId ?? event.itemId))
  if (index < 0 && itemIndex >= 0) return blocks
  const submitted = event.status === 'submitted'
  const remote = submitted && (event.answeredBy === 'mobile' || event.answeredBy === 'remote')
  // A resumed stream may start after the request; the resolution carries the original questions.
  if (index < 0) {
    if (!remote || !event.questions?.length) return blocks
    return [...blocks, {
      kind: 'user_input', id: event.itemId, requestId: event.requestId ?? event.itemId,
      turnId: event.turnId, questions: event.questions, status: 'submitted', live: false,
      answers: event.answers, answeredBy: event.answeredBy, answeredAt: event.answeredAt
    }]
  }
  return blocks.map((block, i) => {
    if (i !== index || block.kind !== 'user_input') return block
    if (isRemoteAnswer(block) && event.status !== 'submitted') return block
    // The legacy local fallback submits by interrupting the original turn.
    if (block.status === 'submitted' && event.status === 'error' &&
      /interrupt|cancelled|canceled/i.test(event.errorMessage ?? '')) return block
    const previousAnswers = remote && !isRemoteAnswer(block) ? undefined : block.answers
    return {
      ...block,
      status: event.status,
      live: false,
      ...(submitted && event.answeredBy ? { answeredBy: event.answeredBy } : {}),
      ...(submitted && event.answeredAt && !block.answeredAt ? { answeredAt: event.answeredAt } : {}),
      answers: event.answers?.length ? event.answers : previousAnswers,
      errorMessage: event.errorMessage ?? (submitted ? undefined : block.errorMessage)
    }
  })
}
