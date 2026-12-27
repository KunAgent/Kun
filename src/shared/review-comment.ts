/**
 * Renderer-facing mirrors of the ADE review-comment wire shapes in
 * kun/src/contracts/review.ts. Kun owns the schema; keep
 * field names aligned.
 */
import type { ReviewRevision } from './review-revision'

export type ReviewCommentAnchor = {
  lineText: string
  /** 2–100 consecutive same-side lines, including lineText. Context is outside the range. */
  rangeLines?: string[]
  before: string[]
  after: string[]
}

export type ReviewCommentSide = 'new' | 'old'

export type ReviewCommentState = 'draft' | 'sent' | 'resolved'

export type ReviewComment = {
  commentId: string
  workspaceId: string
  dispatchId?: string
  path: string
  side: ReviewCommentSide
  /** Current 1-based start; inclusive end = line + (anchor.rangeLines?.length ?? 1) - 1. */
  line: number
  anchor: ReviewCommentAnchor
  body: string
  state: ReviewCommentState
  /** True when reanchoring could not re-locate the line uniquely. */
  outdated: boolean
  revision?: ReviewRevision
  sentInRequestId?: string
  author: 'user' | 'reviewer'
  createdAt: string
  updatedAt: string
}

export type ReviewSendTarget =
  | { kind: 'worker'; workerId: string }
  | { kind: 'manager' }
  | { kind: 'new-worker'; harnessId?: string }

export type ReviewSendRecord = {
  requestId: string
  workspaceId?: string
  round: number
  target: ReviewSendTarget
  commentIds: string[]
  note?: string
  outcomeRef?: string
  sentAt: string
  revision?: ReviewRevision
  clientRequestId?: string
  requestHash?: string
  dispatchId?: string
  userReport?: string
  title?: string
  requestArtifactId?: string
}

export type ReviewSendReservation = Omit<ReviewSendRecord, 'sentAt'> & {
  clientRequestId: string
  requestHash: string
  reservedAt: string
}

export type ReviewCommentFile = {
  workspaceId: string
  comments: ReviewComment[]
  requests: ReviewSendRecord[]
  reservations?: ReviewSendReservation[]
}

export type CreateReviewCommentInput = {
  dispatchId?: string
  path: string
  side: ReviewCommentSide
  line: number
  anchor: ReviewCommentAnchor
  body: string
}

export type UpdateReviewCommentInput = {
  body?: string
  state?: 'draft' | 'resolved'
  restoreSent?: true
  move?: { line: number; lineText: string; expectedRevision: ReviewRevision }
}

export type SendReviewInput = {
  commentIds: string[]
  target: ReviewSendTarget
  note?: string
  clientRequestId?: string
  expectedRevision?: ReviewRevision
}

export type SendReviewResponse = {
  request: ReviewSendRecord
  dispatchId?: string
  workerId?: string
  userReport?: string
  composerContext?: { kind: 'review_request'; title: string; body: string; workspaceId?: string; requestId?: string }
}
