import { HarnessGatewayBindingSchema } from '../contracts/harness-gateway-binding.js'
import { WorkerTaskKindSchema } from '../contracts/ade.js'
import { isValidResearchArtifactPath } from './research-artifact-sync.js'
import { z } from 'zod'

/** `worker_create` tool input. */
export const WorkerCreateInputSchema = z
  .object({
    label: z.string().min(1).max(64),
    role: z.string().max(64).optional(),
    /** Agent roster id: the role this worker plays (and its bound engine). */
    profile: z.string().min(1).max(128).optional(),
    /** Research tasks produce only a `.kun/research/*.md` plan/report; implement tasks edit code. */
    taskKind: WorkerTaskKindSchema.optional(),
    /** Workspace-relative `.kun/research/*.md` report path for research tasks. */
    artifactPath: z.string().trim().min(1).max(260)
      .refine(isValidResearchArtifactPath, {
        message: 'artifactPath must be a workspace-relative .md file under .kun/research/'
      })
      .optional(),
    /** Upstream `#seq` task number (e.g. an implement task following a research task). */
    parentTaskSeq: z.number().int().positive().optional(),
    task: z.string().min(1).max(32_000),
    context: z
      .object({
        files: z.array(z.string().min(1)).max(64).optional(),
        links: z.array(z.string().min(1)).max(32).optional(),
        constraints: z.array(z.string().min(1)).max(32).optional()
      })
      .strict()
      .optional(),
    agent: z
      .object({
        harnessId: z.string().min(1).max(64).optional(),
        model: z.string().min(1).max(512).optional(),
        providerId: z.string().min(1).max(128).optional(),
        credentialMode: z.string().min(1).max(64).optional(),
        gatewayBinding: HarnessGatewayBindingSchema.optional()
      })
      .strict()
      .optional(),
    workspace: z
      .object({
        isolation: z.enum(['worktree', 'local']).optional(),
        /** Reuse a live task workspace instead of creating one. */
        reuseTaskWorkspaceId: z.string().min(1).max(256).optional(),
        startFrom: z
          .discriminatedUnion('kind', [
            z.object({ kind: z.literal('default-branch') }).strict(),
            z.object({ kind: z.literal('current-head') }).strict(),
            z.object({ kind: z.literal('branch'), name: z.string().min(1).max(256) }).strict(),
            // Pre-resolved pin — races fork every contender from the same sha.
            z.object({ kind: z.literal('commit'), sha: z.string().regex(/^[a-f0-9]{7,64}$/) }).strict()
          ])
          .optional()
      })
      .strict()
      .optional(),
    agentSelection: z.enum(['user', 'auto']).optional(),
    permissionMode: z.string().min(1).max(64).optional(),
    lifecycle: z.enum(['persistent', 'ephemeral']).optional(),
    mode: z.enum(['queue', 'interrupt']).optional()
  })
  .strict()
export type WorkerCreateInput = z.infer<typeof WorkerCreateInputSchema>

export const WorkerCreateBatchInputSchema = z
  .object({ items: z.array(WorkerCreateInputSchema).min(1).max(16) })
  .strict()
export type WorkerCreateBatchInput = z.infer<typeof WorkerCreateBatchInputSchema>

export const WorkerStatusInputSchema = z
  .object({ workerId: z.string().min(1).max(256).optional() })
  .strict()

export const WorkerReadInputSchema = z
  .object({
    workerId: z.string().min(1).max(256),
    limit: z.number().int().min(1).max(50).optional()
  })
  .strict()
