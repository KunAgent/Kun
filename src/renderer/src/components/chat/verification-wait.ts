import type { ToolBlock } from '../../agent/types'
import { readToolPresentation } from '../../agent/tool-presentation'

export function verificationWait(block: ToolBlock) {
  if (block.status !== 'running') return null
  const { name, output, state } = readToolPresentation(block)
  if (state !== 'running' || (name !== 'bash' && name !== 'verify_changes')) return null
  if (!output || typeof output !== 'object') return null
  const { status, queue_position: position, queued_at: since, queue_reason: reason } = output as Record<string, unknown>
  if (status !== 'queued' || typeof position !== 'number' || !Number.isSafeInteger(position) || position < 1) return null
  return { position, memory: reason === 'memory', since: typeof since === 'number' && since > 0 ? since : undefined }
}
