import { useRef, useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { MemoryDestructiveConfirmation } from '../memory/MemoryDestructiveConfirmation'
import { memoryImpactClient, type MemoryAction, type MemoryExtent, type MemoryImpact } from './agent-memory-client'
import { roomRequestId } from './rooms-client'

export function AgentMemoryImpact({ agentId, memoryId, conversationId, action, onCancel, onUpdated, cancelRef, onBusy }: {
  agentId: string; memoryId: string; conversationId?: string; action: MemoryAction
  cancelRef?: Ref<HTMLButtonElement>; onBusy?: (busy: boolean) => void
  onCancel: () => void; onUpdated: (cleanupPending: boolean) => void
}) {
  const { t } = useTranslation('common')
  const client = memoryImpactClient(agentId, memoryId, conversationId)
  const [extent, setExtent] = useState<MemoryExtent>('record_and_descendants')
  const [impact, setImpact] = useState<MemoryImpact>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const requestId = useRef('')

  async function run() {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); onBusy?.(true); setError('')
    try {
      if (!impact) {
        const result = await client.preview(action, extent)
        if (!result.previewToken || !result.affectedIds?.includes(memoryId) || result.affectedCount !== result.affectedIds.length) {
          throw new Error(t('memoryImpactInvalid'))
        }
        requestId.current = roomRequestId()
        setImpact(result)
      } else {
        const result = await client.confirm(requestId.current, impact.previewToken)
        onUpdated(Boolean(result.cleanupPending || result.status === 'cleanup_pending'))
      }
    } catch (cause) {
      const status = (cause as { status?: number } | null)?.status
      if (impact && status && status >= 400 && status < 500) {
        setImpact(undefined)
        setError(t('memoryImpactInvalid') + ' ' + String(cause))
      } else {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      inFlight.current = false; setBusy(false); onBusy?.(false)
    }
  }

  return <section className="agent-memory-impact">
    <label>{t('memoryImpactScope')}
      <select value={extent} disabled={busy} onChange={(event) => {
        setExtent(event.target.value as MemoryExtent); setImpact(undefined); setError('')
      }}>
        <option value="record_and_descendants">{t('memoryImpactDescendants')}</option>
        <option value="fact_chain">{t('memoryImpactChain')}</option>
      </select>
    </label>
    {impact ? <>
      <strong>{t('memoryImpactCount', { count: impact.affectedCount })}</strong>
      <ul>{impact.affectedIds.map((id) => <li key={id}><code>{id}</code></li>)}</ul>
      <MemoryDestructiveConfirmation kind={action} memoryId={memoryId} busy={busy}
        onCancel={onCancel} onConfirm={() => void run()} />
    </> : <div className="agent-memory-actions">
      <button ref={cancelRef} type="button" disabled={busy} onClick={onCancel}>{t('roomsCancel')}</button>
      <button type="button" disabled={busy} onClick={() => void run()}>
        {t(action === 'erase' ? 'memoryImpactPreviewErase' : 'memoryImpactPreviewForget')}
      </button>
    </div>}
    {error ? <p role="alert" className="rooms-run-error">{error}</p> : null}
  </section>
}
