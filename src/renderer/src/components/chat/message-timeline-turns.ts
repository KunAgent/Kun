import type { ChatBlock } from '../../agent/types'
import { isBackgroundShellNoticeUserMessage } from '@shared/background-shell-notice'
import { isBackgroundSubagentNoticeUserMessage } from '@shared/background-subagent-notice'
import { isWorkerUpdateNoticeUserMessage } from '@shared/worker-update-notice'
import { hasPendingRuntimeWork } from '../../store/chat-store-runtime-helpers'

export type Turn = {
  turnId?: string
  user?: Extract<ChatBlock, { kind: 'user' }>
  blocks: ChatBlock[]
}

/** Stable owner of inline cards, including legacy turns without a runtime id. */
export function turnContentId(turn: Turn): string {
  return (
    turn.turnId ||
    turn.user?.turnId ||
    turn.user?.meta?.turnId ||
    turn.user?.id ||
    turn.blocks.find((block) => block.turnId)?.turnId ||
    ''
  ).trim()
}

/** Resolve historical turn intent from its durable user-item projection. */
export function turnTaskSurface(turn: Turn): 'code' | 'design' {
  const meta = turn.user?.meta
  if (meta?.agentSurface === 'design' || meta?.designProfile || meta?.guiDesignMode) return 'design'
  return 'code'
}

// A host follow-up must remain visible even when legacy notice hints overlap.
function isNoticeCandidate(block: ChatBlock): block is Extract<ChatBlock, { kind: 'user' }> {
  return block.kind === 'user' && !block.meta?.watchAction
}

export function isBackgroundShellNoticeBlock(block: ChatBlock): boolean {
  return isNoticeCandidate(block) && isBackgroundShellNoticeUserMessage(block)
}

export function isBackgroundSubagentNoticeBlock(block: ChatBlock): boolean {
  return isNoticeCandidate(block) && isBackgroundSubagentNoticeUserMessage(block)
}

export function isGraphRuntimeNoticeBlock(block: ChatBlock): boolean {
  return isNoticeCandidate(block) && block.meta?.messageSource === 'graph_runtime'
}

export function isDesignContinuationBlock(block: ChatBlock): boolean {
  return isNoticeCandidate(block) && block.meta?.messageSource === 'design_continuation'
}

/** ADE manager wake-up batch — card content, not a user bubble. */
export function isWorkerUpdateNoticeBlock(block: ChatBlock): boolean {
  return isNoticeCandidate(block) && isWorkerUpdateNoticeUserMessage(block)
}

export function isBackgroundNoticeBlock(block: ChatBlock): boolean {
  return (
    isBackgroundShellNoticeBlock(block) ||
    isBackgroundSubagentNoticeBlock(block) ||
    isGraphRuntimeNoticeBlock(block) ||
    isDesignContinuationBlock(block) ||
    isWorkerUpdateNoticeBlock(block)
  )
}

/**
 * A guided/steered user input appended inside a turn that already owns its
 * user bubble. Internal runtime notices stay process content, not bubbles.
 */
export function isAppendedUserBlock(
  block: ChatBlock
): block is Extract<ChatBlock, { kind: 'user' }> {
  return block.kind === 'user' && !isBackgroundNoticeBlock(block)
}

export function groupTurns(blocks: ChatBlock[]): Turn[] {
  const turns: Turn[] = []
  const turnsById = new Map<string, Turn>()
  let current: Turn | null = null

  for (const block of blocks) {
    const turnId = block.turnId?.trim() || (
      block.kind === 'user' ? block.meta?.turnId?.trim() : undefined
    )
    if (
      block.kind === 'user' &&
      (isBackgroundShellNoticeBlock(block) ||
        isBackgroundSubagentNoticeBlock(block) ||
        isWorkerUpdateNoticeBlock(block))
    ) {
      let turn = turnId ? turnsById.get(turnId) : undefined
      if (!turn) turn = current ?? undefined
      if (!turn) {
        turn = { ...(turnId ? { turnId } : {}), blocks: [] }
        turns.push(turn)
      }
      if (turnId && !turnsById.has(turnId)) turnsById.set(turnId, turn)
      turn.blocks.push(block)
      current = turn
      continue
    }
    if (turnId) {
      let turn = turnsById.get(turnId)
      if (!turn) {
        turn = { turnId, blocks: [] }
        turnsById.set(turnId, turn)
        turns.push(turn)
      }
      if (isAppendedUserBlock(block) && !turn.user) {
        turn.user = block
      } else {
        turn.blocks.push(block)
      }
      if (isAppendedUserBlock(block)) current = turn
      continue
    }
    if (block.kind === 'user') {
      if (isBackgroundNoticeBlock(block)) {
        if (!current) current = { blocks: [] }
        current.blocks.push(block)
        continue
      }
      current = { user: block, blocks: [] }
      turns.push(current)
      continue
    }
    if (!current) {
      current = { blocks: [] }
      turns.push(current)
    }
    current.blocks.push(block)
  }

  return turns
}

/** Bind live state to its durable runtime turn instead of assuming the last UI turn owns it. */
export function activeTimelineTurnIndex(
  turns: readonly Turn[],
  currentTurnId?: string | null,
  currentTurnUserId?: string | null
): number {
  const normalizedTurnId = currentTurnId?.trim()
  if (normalizedTurnId) {
    const index = turns.findIndex((turn) => turn.turnId === normalizedTurnId ||
      turn.blocks.some((block) => block.turnId === normalizedTurnId))
    if (index >= 0) return index
  }
  const normalizedUserId = currentTurnUserId?.trim()
  if (normalizedUserId) {
    const index = turns.findIndex((turn) => turn.user?.id === normalizedUserId ||
      turn.blocks.some((block) => block.kind === 'user' && block.id === normalizedUserId))
    if (index >= 0) return index
  }
  return turns.length - 1
}

/** Keep the visible task's wall clock across runtime wake-ups, including waiting gaps. */
export function timelineTaskStartedAtMs(
  turn: Turn,
  starts: Record<string, number>,
  runtimeStartedAtMs?: number
): number | undefined {
  const user = turn.user
  const recordedStart = user ? starts[user.id] : undefined
  const hasContinuation = turn.blocks.some((block) =>
    isBackgroundNoticeBlock(block) && block.turnId !== turn.turnId)
  // createdAt survives reloads; only use it instead of a runtime start for a
  // continuation, since a queued user's creation can precede actual execution.
  const createdAt = user?.createdAt ? Date.parse(user.createdAt) : NaN
  const taskStart = recordedStart ?? (
    (hasContinuation || runtimeStartedAtMs === undefined) && Number.isFinite(createdAt)
      ? createdAt : undefined
  )
  if (taskStart === undefined) return runtimeStartedAtMs
  return runtimeStartedAtMs === undefined ? taskStart : Math.min(taskStart, runtimeStartedAtMs)
}

export function stableTurnKey(turn: Turn, fallbackIndex: number): string {
  return turn.turnId ?? turn.user?.id ?? turn.blocks[0]?.id ?? `turn-${fallbackIndex}`
}

export function sameTurnContent(left: Turn, right: Turn): boolean {
  if (left.turnId !== right.turnId) return false
  if (left.user !== right.user) return false
  if (left.blocks.length !== right.blocks.length) return false
  for (let index = 0; index < left.blocks.length; index += 1) {
    if (left.blocks[index] !== right.blocks[index]) return false
  }
  return true
}

export function splitThink(text: string): { think: string; content: string } {
  const match = text.match(/<think>([\s\S]*?)(?:<\/think>|$)/)
  if (!match) return { think: '', content: text }
  return {
    think: match[1].trim(),
    content: text.replace(/<think>[\s\S]*?(?:<\/think>|$)/, '').trim()
  }
}

export function blockHasPendingRuntimeWork(block: ChatBlock): boolean {
  return hasPendingRuntimeWork(block)
}

export function isProcessBlock(block: ChatBlock): boolean {
  return (
    isBackgroundShellNoticeBlock(block) ||
    isBackgroundSubagentNoticeBlock(block) ||
    isWorkerUpdateNoticeBlock(block) ||
    block.kind === 'reasoning' ||
    block.kind === 'tool' ||
    block.kind === 'compaction' ||
    block.kind === 'handoff' ||
    block.kind === 'approval' ||
    block.kind === 'approval_review' ||
    block.kind === 'user_input' ||
    block.kind === 'system'
  )
}

