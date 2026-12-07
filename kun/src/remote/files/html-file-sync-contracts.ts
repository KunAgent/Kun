import { z } from 'zod'
import { validHtmlFilePath } from '@kun/remote-protocol'
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
export const HtmlFileSyncParamSchemas = {
  'file.sync.describe': z.object({ projectId: id, relativePath: z.string().refine(validHtmlFilePath) }).strict(),
  'file.sync.list': z.object({}).strict(),
  'file.sync.ack': z.object({ offerId: id, version: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
} as const
