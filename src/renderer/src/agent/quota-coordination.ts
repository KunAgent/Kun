import {
  AttentionSnapshotSchema, HealthSchema, QuotaJobSchema, type MergeAttentionCommand, type QuotaCommand, type QuotaTarget
} from '../../../../kun/src/contracts/quota-coordination'
import { rendererRuntimeClient } from './runtime-client'

export const attentionChanged = 'kun:attention-changed'
export const refreshAttention = () => window.dispatchEvent(new Event(attentionChanged))

async function request(command?: QuotaCommand) {
  const response = command
    ? await rendererRuntimeClient.runtimeRequest('/v1/quota-coordination', 'POST', JSON.stringify(command))
    : await rendererRuntimeClient.runtimeRequest('/v1/attention', 'GET', undefined, { priority: 'background' })
  if (!response.ok) throw new Error('Quota coordination unavailable')
  return JSON.parse(response.body)
}

type Origin = { threadId: string; turnId: string }
export const coordination = {
  async attention() { return AttentionSnapshotSchema.parse(await request()) },
  async changeMergeAttention(command: MergeAttentionCommand) {
    try {
      const response = await rendererRuntimeClient.runtimeRequest('/v1/attention/merges', 'POST', JSON.stringify(command))
      if (!response.ok || JSON.parse(response.body)?.ok !== true) throw new Error('Could not update merge reminders')
    } finally {
      refreshAttention()
    }
  },
  async health(threadId: string, target: QuotaTarget, probe: 'peek' | 'read' | 'refresh') {
    return HealthSchema.parse(await request({ action: 'health', threadId, target, probe }))
  },
  async reserve(origin: Origin, target: QuotaTarget, version: string) {
    const result = await request({ action: 'reserve', ...origin, target, version })
    if (typeof result?.lease !== 'string' || !result.lease) throw new Error('Reservation refused')
    return result.lease as string
  },
  async release(lease: string) { await request({ action: 'release', lease }) },
  async watch(origin: Origin, target: QuotaTarget, version: string) {
    const job = QuotaJobSchema.parse(await request({ action: 'watch', ...origin, target, version }))
    refreshAttention()
    return job
  },
  async dismiss({ threadId, turnId }: Origin) {
    await request({ action: 'dismiss', threadId, turnId })
    refreshAttention()
  }
}
