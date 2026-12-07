import type { ThreadAgentSurface } from '../contracts/threads.js'
import { TurnConflictError } from './turn-conflict-error.js'

export class TaskSurfaceLockedError extends TurnConflictError {
  constructor(
    readonly lockedSurface: ThreadAgentSurface,
    readonly requestedSurface: ThreadAgentSurface
  ) {
    super(`task surface is locked to ${lockedSurface}; received ${requestedSurface}`)
    this.name = 'TaskSurfaceLockedError'
  }
}

export class DesignProfileLockedError extends TurnConflictError {
  constructor(
    readonly lockedAtTurnId: string,
    readonly details: {
      lockedDocumentId?: string
      lockedBoardArtifactId?: string
      mismatch?: 'profile' | 'document-target'
    } = {}
  ) {
    super('Design task profile is locked and does not match the submitted profile')
    this.name = 'DesignProfileLockedError'
  }
}
