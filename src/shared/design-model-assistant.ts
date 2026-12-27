import { z } from 'zod'

// Only small, plain-data snapshots cross the model boundary. IDs are indices
// in this editor session, never file paths, object UUIDs or property paths.
const id = z.number().int().min(0).max(9999)
const component = z.number().finite().min(-1e6).max(1e6)
const vector = z.array(component).length(3)
const unit = z.number().finite().min(0).max(1)
const part = z.object({
  id,
  name: z.string().max(80),
  position: vector,
  rotation: vector,
  scale: vector,
  visible: z.boolean(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  metalness: unit.optional(),
  roughness: unit.optional(),
  opacity: unit.optional()
}).strict()

export const modelEditRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(1000),
  selected: id,
  parts: z.array(part).min(1).max(100),
  clips: z.array(z.string().max(80)).max(256)
}).strict().refine(request => {
  const ids = new Set(request.parts.map(item => item.id))
  return ids.has(request.selected) && ids.size === request.parts.length
})

const edit = part.omit({ name: true }).partial().extend({
  id,
  scale: vector.refine(values => values.every(value => Math.abs(value) >= 1e-6)).optional()
}).strict().refine(value => Object.keys(value).some(key => key !== 'id'))

export const modelEditPlanSchema = z.object({
  edits: z.array(edit).max(32),
  playback: z.object({
    clip: z.number().int().min(0).max(255),
    speed: z.number().finite().min(0.25).max(2)
  }).strict().optional()
}).strict().refine(plan => plan.edits.length > 0 || !!plan.playback)

export type ModelEditRequest = z.infer<typeof modelEditRequestSchema>
export type ModelEditPlan = z.infer<typeof modelEditPlanSchema>
export type ModelEditResponse = { ok: true; plan: ModelEditPlan } | { ok: false; reason: 'invalid' | 'unavailable' }
