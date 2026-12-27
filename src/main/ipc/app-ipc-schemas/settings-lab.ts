import { z } from 'zod'
import { MODEL_REASONING_EFFORTS } from '../../../shared/app-settings-types-provider'

export const kunFastContextPatchSchema = z.object({
  enabled: z.boolean().optional(),
  model: z.string().trim().max(256).optional(),
  providerId: z.string().trim().max(128).optional(),
  reasoningEffort: z.enum(MODEL_REASONING_EFFORTS).optional(),
  fast: z.boolean().optional()
}).strict()

const kundiveReference = (max: number) => z.string().trim().max(max).regex(/^[^\p{Cc}\p{Cf}]*$/u).optional()

/** Lab (experimental) settings patch accepted by the settings:set IPC. */
export const kunLabPatchSchema = z.object({
  kundive: z.object({
    enabled: z.boolean().optional(),
    providerId: kundiveReference(128),
    accountId: kundiveReference(128),
    model: kundiveReference(512)
  }).strict().optional(),
  pptAgent: z.object({
    enabled: z.boolean().optional(),
    imageAssets: z.boolean().optional()
  }).strict().optional(),
  conversationVisualization: z.object({
    enabled: z.boolean().optional()
  }).strict().optional(),
  autoPlanBuild: z.object({
    enabled: z.boolean().optional(),
    confirmation: z.enum(['always', 'defaults']).optional(),
    defaultBuildMode: z.enum(['direct', 'scheduled']).optional(),
    useWorktreeByDefault: z.boolean().optional(),
    scheduledDefaults: z.object({
      providerId: z.string().trim().max(128).optional(),
      model: z.string().trim().max(256).optional(),
      reasoningEffort: z.enum(MODEL_REASONING_EFFORTS).optional(),
      timeZone: z.string().trim().max(128).optional()
    }).strict().optional()
  }).strict().optional(),
  opencodeReferenceBranches: z.object({ enabled: z.boolean().optional() }).strict().optional(),
  claudeCodeReferenceBranches: z.object({ enabled: z.boolean().optional() }).strict().optional(),
  codexReferenceBranches: z.object({
    enabled: z.boolean().optional()
  }).strict().optional(),
  codeMode: z.object({ enabled: z.boolean().optional() }).strict().optional(),
  projectBoard: z.object({
    enabled: z.boolean().optional()
  }).strict().optional(),
  assistantMailbox: z.object({
    enabled: z.boolean().optional(),
    autoContinueEnabled: z.boolean().optional()
  }).strict().optional()
}).strict()
