import { z } from 'zod'
import type { DailyNoteSnapshot } from '../../kun/src/contracts/daily-notes'
import {
  dailyNotesOrganizationMutationSchema,
  type DailyNotesOrganizationMutation,
  type DailyNotesOrganizationRejectionCode,
  type DailyNotesOrganizationSnapshot
} from './daily-notes-organization'

/**
 * Typed boundary for the local Daily Notes classification (groups, lists,
 * tags, task assignments) between renderer and main.
 *
 * Every request carries the caller's notebook `scope` and never a directory:
 * the main process resolves the active notebook itself, so a renderer cannot
 * point a write at another account's files. `expectedRevision` makes each
 * change a compare-and-swap; a stale value is reported as `conflict` and never
 * overwritten.
 */

/**
 * Notebook identity published by the account layer as
 * `<owner|guest>:<generation>:<account|local>`. The shape check rejects paths,
 * empty values and free-form strings before they reach the trust check.
 */
export const dailyNotesNotebookScopeSchema = z
  .string()
  .regex(
    /^[A-Za-z0-9_.-]{1,64}:\d{1,10}:(?:account|local)$/,
    'A notebook scope must be the identity published for the active notebook'
  )

export const dailyNotesOrganizationReadRequestSchema = z.strictObject({
  scope: dailyNotesNotebookScopeSchema
})

export const dailyNotesOrganizationMutateRequestSchema = z.strictObject({
  scope: dailyNotesNotebookScopeSchema,
  expectedRevision: z.number().int().nonnegative(),
  mutation: dailyNotesOrganizationMutationSchema
})

/**
 * A legacy task is addressed by the line and text the renderer just rendered,
 * plus the Markdown revision it rendered from. Both must still match, so a
 * stale render can never attach an id to a different task; the id itself is
 * only ever written through the revision-checked note writer.
 */
export const dailyNotesOrganizationAdoptTaskRequestSchema = z.strictObject({
  scope: dailyNotesNotebookScopeSchema,
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A note day is required'),
  expectedRevision: z.string().min(1).max(256),
  task: z.strictObject({
    line: z.number().int().nonnegative().max(1_000_000),
    text: z.string().min(1).max(2_000)
  })
})

export type DailyNotesOrganizationReadRequest = z.infer<typeof dailyNotesOrganizationReadRequestSchema>
export type DailyNotesOrganizationMutateRequest = z.infer<typeof dailyNotesOrganizationMutateRequestSchema>
export type DailyNotesOrganizationAdoptTaskRequest = z.infer<
  typeof dailyNotesOrganizationAdoptTaskRequestSchema
>

export type DailyNotesOrganizationReadResult =
  | { status: 'ok'; scope: string; snapshot: DailyNotesOrganizationSnapshot }
  /** The active notebook changed; the snapshot belongs to a previous identity. */
  | { status: 'stale-identity' }

export type DailyNotesOrganizationMutateResult =
  | { status: 'saved'; scope: string; snapshot: DailyNotesOrganizationSnapshot; changed: boolean }
  | { status: 'conflict'; scope: string; snapshot: DailyNotesOrganizationSnapshot }
  | { status: 'rejected'; code: DailyNotesOrganizationRejectionCode; message: string }
  | { status: 'stale-identity' }

export type DailyNotesTaskAdoptionResult =
  | {
      status: 'adopted'
      scope: string
      taskId: string
      /** Note revision after the write; the renderer must adopt this text. */
      revision: string
      markdown: string
      /** False when the task already carried the id and nothing was written. */
      changed: boolean
    }
  | { status: 'conflict'; scope: string; current: DailyNoteSnapshot }
  /** The rendered task is no longer at that line with that text. */
  | { status: 'stale-task'; scope: string }
  | { status: 'stale-identity' }

export type DailyNotesOrganizationChangedEvent = { scope: string }

export interface DailyNotesOrganizationBridge {
  readOrganization(
    request: DailyNotesOrganizationReadRequest
  ): Promise<DailyNotesOrganizationReadResult>
  mutateOrganization(
    request: DailyNotesOrganizationMutateRequest
  ): Promise<DailyNotesOrganizationMutateResult>
  /** Adopt a stable id for a legacy task the user explicitly categorized. */
  adoptTaskOrganization(
    request: DailyNotesOrganizationAdoptTaskRequest
  ): Promise<DailyNotesTaskAdoptionResult>
  onOrganizationChanged(listener: (event: DailyNotesOrganizationChangedEvent) => void): () => void
}

export type { DailyNotesOrganizationMutation, DailyNotesOrganizationSnapshot }
