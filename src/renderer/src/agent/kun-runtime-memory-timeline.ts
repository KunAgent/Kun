import { kunMemoryRecordPath } from '@shared/kun-endpoints'
import { parseRuntimeErrorBody, runtimeErrorToError } from '@shared/runtime-error'
import { MemoryTimelineRequest, MemoryTimelineResult } from '../../../../kun/src/contracts/memory-timeline'
import type { CoreMemoryRecordJson } from './kun-contract'
import { rendererRuntimeClient } from './runtime-client'

export { availableTimelineEntries, type MemoryChange, type MemoryTimelineEntry, type MemoryTimelineProposal, type MemoryTimelineResult } from '../../../../kun/src/contracts/memory-timeline'

export async function requestMemoryTimeline(record: CoreMemoryRecordJson, request: MemoryTimelineRequest): Promise<MemoryTimelineResult> {
  const params = new URLSearchParams()
  if (record.workspace) params.set('workspace', record.workspace)
  if (record.project) params.set('project', record.project)
  const path = kunMemoryRecordPath(record.id) + '/timeline' + (params.size ? '?' + params : '')
  const response = await rendererRuntimeClient.runtimeRequest(path, 'POST', JSON.stringify(MemoryTimelineRequest.parse(request)))
  if (!response.ok) throw runtimeErrorToError(parseRuntimeErrorBody(response.body, 'Memory timeline unavailable.'))
  const result = MemoryTimelineResult.parse(JSON.parse(response.body))
  if (result.memoryId !== record.id) throw new Error('Unexpected memory timeline')
  return result
}
