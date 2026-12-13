import { z } from 'zod'
import { isNoteDay } from '../contracts/daily-notes.js'

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isNoteDay, 'Invalid calendar date')
const Revision = z.string().min(1).max(180)
const Title = z.string().trim().min(1).max(500).refine(value => !/<!--kun:/i.test(value), 'Reserved notebook marker')
const Quadrant = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
const Notes = z.array(z.string().trim().min(1).max(2000).refine(
  value => !/[\r\n]|<!--kun:|^(?:[-+*]\s+\[[ xX]\]|`{3,}|~{3,})/i.test(value), 'Use one plain note per line'
)).max(100)
const Selector = z.object({
  taskId: z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/).optional(),
  linkId: z.string().min(1).max(128).optional(),
  line: z.number().int().nonnegative().optional()
}).strict().refine(value => value.taskId !== undefined || value.linkId !== undefined || value.line !== undefined,
  'Supply taskId, linkId or zero-based line')

export const ReadInput = z.object({
  day: Day.optional(), recentLimit: z.number().int().min(1).max(30).default(7),
  openOnly: z.boolean().default(false)
}).strict()
export const ListInput = z.object({
  fromDay: Day.optional(), toDay: Day.optional(), beforeDay: Day.optional(),
  limit: z.number().int().min(1).max(30).default(14),
  openOnly: z.boolean().default(false), query: z.string().trim().min(1).max(500).optional()
}).strict()
export const AddInput = z.object({
  day: Day.optional(), text: Title, quadrant: Quadrant.optional(), notes: Notes.optional(),
  parentLine: z.number().int().nonnegative().optional(), expectedRevision: Revision.optional()
}).strict().refine(value => value.parentLine === undefined || value.expectedRevision, 'A parent line requires expectedRevision')
export const DoneInput = z.object({
  day: Day.optional(), taskText: z.string().trim().min(1).max(500).optional(),
  linkId: z.string().trim().min(1).max(128).optional(), done: z.boolean().default(true)
}).strict().refine(value => value.taskText || value.linkId, 'Supply taskText or linkId')
export const UpdateInput = z.object({
  day: Day, expectedRevision: Revision, task: Selector, title: Title.optional(), done: z.boolean().optional(),
  quadrant: Quadrant.nullable().optional(), notes: Notes.optional()
}).strict().refine(value => [value.title, value.done, value.quadrant, value.notes].some(field => field !== undefined), 'Supply a change')
export const MoveInput = z.object({
  fromDay: Day, toDay: Day, expectedRevision: Revision, tasks: z.array(Selector).min(1).max(256)
}).strict().refine(value => value.fromDay !== value.toDay, 'Choose a different destination day')
export const RolloverInput = z.object({
  toDay: Day.optional(), fromDays: z.array(Day).min(1).max(366).optional(), beforeDay: Day.optional(),
  pruneEmptyOpenTasks: z.boolean().default(true)
}).strict()
export const DeleteInput = z.object({ day: Day, expectedRevision: Revision, task: Selector }).strict()
