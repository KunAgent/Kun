import { z } from 'zod'
import { PAPER_RESEARCH_VALUES, paperProjectSchema } from '../../../shared/paper/paper-meta-v2'
import {
  MAX_PATH_LENGTH,
  trimmedString
} from './common'

const papersDirSchema = z.string().trim().max(240).optional()

const workspaceScoped = {
  workspaceRoot: trimmedString(MAX_PATH_LENGTH),
  papersDir: papersDirSchema
}

const unitDirSchema = z.string().trim().min(1).max(MAX_PATH_LENGTH)

const metaPatchSchema = z
  .object({
    title: z.string().max(2_000).optional(),
    authors: z.array(z.string().max(400)).max(200).optional(),
    abstract: z.string().max(32_000).nullable().optional(),
    year: z.string().max(40).nullable().optional(),
    venue: z.string().max(400).nullable().optional(),
    arxivId: z.string().max(80).nullable().optional(),
    doi: z.string().max(200).nullable().optional(),
    tags: z.array(z.string().max(40)).max(32).optional(),
    status: z.enum(['unread', 'reading', 'read']).optional(),
    projectChange: z.object({ name: paperProjectSchema, add: z.boolean() }).strict().optional(),
    researchValue: z.enum(PAPER_RESEARCH_VALUES).optional(),
    researchNote: z.string().max(1000).nullable().optional(),
    usedInWriting: z.boolean().optional(),
    rating: z.number().int().min(1).max(5).nullable().optional(),
    pdfFile: z.string().max(MAX_PATH_LENGTH).nullable().optional(),
    needsReview: z.boolean().optional()
  })
  .strict()

export const paperLibraryListPayloadSchema = z.object({ ...workspaceScoped }).strict()

export const paperReadingActivityPayloadSchema = z.object({ ...workspaceScoped }).strict()

export const paperLibraryDetectPayloadSchema = z
  .object({
    workspaceRoots: z.array(trimmedString(MAX_PATH_LENGTH)).max(64),
    papersDir: papersDirSchema
  })
  .strict()

export const paperUpdateMetaPayloadSchema = z
  .object({
    workspaceRoot: trimmedString(MAX_PATH_LENGTH),
    unitDir: unitDirSchema,
    patch: metaPatchSchema
  })
  .strict()

export const paperMoveToGroupPayloadSchema = z
  .object({
    workspaceRoot: trimmedString(MAX_PATH_LENGTH),
    unitDir: unitDirSchema,
    /** Subgroup path under the papers dir; '' moves to the top level. */
    group: z.string().trim().max(240)
  })
  .strict()

export const paperCreateGroupPayloadSchema = z
  .object({
    workspaceRoot: trimmedString(MAX_PATH_LENGTH),
    /** New folder path under the papers dir, e.g. `survey` or `nlp/agents`. */
    group: z.string().trim().min(1).max(240)
  })
  .strict()

export const paperTrashUnitPayloadSchema = z
  .object({
    workspaceRoot: trimmedString(MAX_PATH_LENGTH),
    unitDir: unitDirSchema
  })
  .strict()

export const paperDownloadPdfPayloadSchema = z
  .object({
    workspaceRoot: trimmedString(MAX_PATH_LENGTH),
    unitDir: unitDirSchema,
    expectedImportedAt: z.string().max(80).optional(),
    pdfUrl: z.string().max(2_000).regex(/^https:\/\/\S+$/i).optional(),
    doi: z.string().max(300).regex(/^10\.\d{4,9}\/\S+$/).optional()
  })
  .strict()

export const paperLocalStateReadPayloadSchema = z
  .object({ libraryRoot: trimmedString(MAX_PATH_LENGTH) })
  .strict()

export const paperLocalStateWritePayloadSchema = z
  .object({
    libraryRoot: trimmedString(MAX_PATH_LENGTH),
    unitRelDir: z.string().trim().min(1).max(MAX_PATH_LENGTH),
    patch: z
      .object({
        favoriteFor: z.string().max(80).nullable().optional(),
        lastOpenedAt: z.string().max(80).optional(),
        lastPage: z.number().int().min(1).max(100_000).nullable().optional(),
        pageCount: z.number().int().min(1).max(100_000).nullable().optional()
      })
      .strict()
  })
  .strict()

export const paperExportBibtexPayloadSchema = z
  .object({
    ...workspaceScoped,
    unitDir: unitDirSchema.optional()
  })
  .strict()

export const paperImportBibtexPayloadSchema = z
  .object({
    workspaceRoot: trimmedString(MAX_PATH_LENGTH),
    parentDir: trimmedString(MAX_PATH_LENGTH).optional(),
    bibtex: z.string().max(2_000_000),
    downloadPdfs: z.boolean(),
    requestId: trimmedString(128)
  })
  .strict()
