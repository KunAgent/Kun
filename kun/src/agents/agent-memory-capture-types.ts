import type { MemoryRecord, MemorySourceEvidence } from '../contracts/memory.js'
import type { MemoryCandidate } from '../contracts/memory-distillation.js'
import type { UsageSnapshot } from '../contracts/usage.js'
import type { MemoryExtractionTarget } from '../contracts/agent-memory-extraction.js'

export type AgentMemoryScrubFailure = {
  fingerprint: string; attempts: number; nextRetryAt?: number
}

export type AgentMemoryCapture = {
  id: string; phase: 'capture'; participantAgentId: string; roomId: string; rootRequestId: string;
  memberId: string; generation?: number; taskScopeId?: string; handoffId?: string; budgetRootRequestId?: string; budgetGeneration?: number; memoryConversationId?: string; status: 'pending' | 'running' | 'completed' | 'failed' | 'deferred' | 'cancelled';
  retryGeneration?: number; retryAt?: number
  attempts: number; reviewIds?: string[]; messageIds: string[]; taskIds: string[]; sourceSeq: number; capturedSeq?: number;
  runId?: string; snapshot?: AgentMemoryCaptureSnapshot; error?: string; scrubFailure?: AgentMemoryScrubFailure
}
export type AgentMemoryCaptureSnapshot = {
  /** Explicit, secret-free route for this attempt. Absent on automatic and legacy captures. */
  target?: MemoryExtractionTarget
  fallback?: MemoryExtractionTarget
  sources: MemorySourceEvidence[]; comparisonRecords: MemoryRecord[]; input: string;
  /** Host-verified, complete passages keyed by current user source ID; empty means no eligible evidence. */
  privatePreferenceSources?: Record<string, string[]>;
  messageIds: string[]; taskIds: string[]; reviewIds?: string[]; model: string; providerId?: string; accountId?: string; observedAt: string; sourceSeq: number
}
export type AgentMemoryCandidate = {
  id: string; phase: 'candidate'; participantAgentId: string; roomId: string; rootRequestId: string;
  status: 'pending' | 'completed' | 'skipped' | 'conflicted'; candidate: MemoryCandidate;
  action: 'create' | 'update' | 'supersede'; targetId?: string; targetFingerprint?: string; targetRevision?: number;
  factKey?: string; normalizedValue?: string;
  changeKind?: 'create' | 'reinforce' | 'correct' | 'supersede' | 'review' | 'noop';
  codeImport?: { id: string; project: string; threadId: string; turnId: string; itemId: string; digest: string };
  /** Every input revision used by an evidence-backed review, including the target. */
  tidyUpInputs?: Array<{ id: string; fingerprint: string }>
  /** Original capture isolation; absent on legacy records, never infer a broader scope. */
  captureScope?: { conversationId: string; taskId?: string; handoffId?: string };
  runId: string; sourceMessageIds: string[]; memoryId?: string; reason?: string; scrubFailure?: AgentMemoryScrubFailure
}
export type AgentMemoryCaptureResult = {
  usedTarget?: MemoryExtractionTarget
  retryAfterMs?: number
  candidates: Array<{ candidate: MemoryCandidate; action: 'create' | 'update' | 'supersede';
    targetId?: string; targetFingerprint?: string; factKey?: string; normalizedValue?: string;
    /** When set, the coordinator must hold this candidate as a pending
     * review record with this reason instead of applying it automatically,
     * even when the decision action is 'create'. */
    reviewReason?: string }>;
  usage?: UsageSnapshot; error?: string; diagnostics?: string[]; elapsedMs: number
}
