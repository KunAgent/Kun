import type { ThreadRecord } from '../contracts/threads.js'
import type { Turn, TurnClientSurface } from '../contracts/turns.js'

// Scope only. Intent belongs to the agent reading the conversation, not a keyword detector.
export function prefersCodeExplanation(thread: ThreadRecord, turn: Turn, surface: TurnClientSurface): boolean {
  return turn.guiCodeLearning === true && surface === 'gui' && (turn.agentSurface ?? thread.agentSurface ?? 'code') === 'code' &&
    (thread.relation === 'primary' || thread.relation === 'fork') && thread.workspaceMode !== 'ade' &&
    !thread.roomContext && !thread.executionUnit && !thread.ownerExtensionId && !thread.extensionBudget &&
    turn.orchestration !== 'graph' && !turn.messageSource && !turn.subagentResume && !turn.sessionWatch &&
    !turn.paperContext && !turn.imContext && !turn.guiDesignMode && !turn.guiDesignArtifact &&
    !turn.guiDesignCanvas && !turn.guiExcalidrawCanvas && !turn.clientRequestId?.startsWith('canvas-browser:')
}

// A normal paragraph stays readable in plain text, copies and exports. Only
// the Code timeline decorates it; neither instruction is part of history.
export const codeDirectAnswerStyle = 'Direct code answers only: put a useful, non-obvious takeaway on a final line starting with 💡. Skip if redundant or result-only. No extra work.'
export const codeDeliveryStyle = 'If useful, close the final answer with one short sentence on a non-obvious cause or trade-off. Start that line with 💡. Skip routine or result-only cases. No extra work.'
