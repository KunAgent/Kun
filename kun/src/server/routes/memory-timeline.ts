import { MemoryTimelineResult } from '../../contracts/memory-timeline.js'
import { MemoryTimelineInput } from '../../manager/memory-timeline-input.js'
import { MemoryTimelineUnavailableError } from '../../manager/manager-memory-errors.js'
import { MemoryErasureIncompleteError } from '../../memory/memory-erasure-error.js'
import { MemoryForgottenError } from '../../memory/memory-forgetting.js'
import { MemoryNotFoundError } from '../../memory/memory-not-found-error.js'
import { MemoryRevisionConflictError } from '../../memory/memory-revisions.js'
import type { MemoryStore } from '../../memory/memory-store.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse, type JsonResponse } from '../response.js'
import { ERRORS } from './runtime-error.js'

export async function memoryTimeline(store: MemoryStore | undefined, id: string, request: Request): Promise<JsonResponse> {
  if (!store?.timeline) return ERRORS.unavailable('memory timeline is unavailable')
  const body = await readJsonBody(request)
  if (!body.ok) return body.response
  const query = new URL(request.url).searchParams
  const access = Object.fromEntries(query)
  if (Object.keys(access).length !== query.size) return ERRORS.validation('duplicate memory timeline scope')
  const parsed = MemoryTimelineInput.safeParse({ id, request: body.value, access })
  if (!parsed.success) return ERRORS.validation('invalid memory timeline request', parsed.error.issues)
  try {
    const result = await store.timeline(id, parsed.data.request, parsed.data.access)
    return jsonResponse(MemoryTimelineResult.parse(result))
  } catch (error) {
    if (error instanceof MemoryTimelineUnavailableError || error instanceof MemoryErasureIncompleteError) return ERRORS.unavailable(error.message)
    if (error instanceof MemoryRevisionConflictError || error instanceof MemoryForgottenError) return ERRORS.conflict(error.message)
    if (error instanceof MemoryNotFoundError) return ERRORS.notFound(error.message)
    throw error
  }
}
