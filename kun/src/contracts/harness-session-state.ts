import { z } from 'zod'
import { RuntimeEventBase } from './runtime-event-base.js'
import { HarnessIdSchema } from './harness.js'
import { HarnessNativeAgentListSchema } from './harness-native-agents.js'
import { HarnessConfigOptionSchema, HarnessSessionSettingListSchema } from './harness-session-settings.js'

/**
 * Harness-reported session surface state: slash commands, current mode,
 * config options and generic settings. Composer controls refresh off this.
 */
export const HarnessSessionStateEvent = RuntimeEventBase.extend({
  kind: z.literal('harness_session_state'),
  harnessId: HarnessIdSchema,
  commands: z
    .array(
      z
        .object({
          name: z.string().min(1).max(256),
          description: z.string().max(4_096).optional(),
          inputHint: z.string().max(4_096).optional()
        })
        .strict()
    )
    .max(200)
    .optional(),
  configOptions: z.array(HarnessConfigOptionSchema).max(32).optional(),
  currentModeId: z.string().max(256).optional(),
  agents: HarnessNativeAgentListSchema.optional(),
  /** Agent-published controls Kun does not model itself. */
  settings: HarnessSessionSettingListSchema.optional()
})
export type HarnessSessionStateEvent = z.infer<typeof HarnessSessionStateEvent>
