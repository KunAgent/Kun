import { useEffect, useState } from 'react'
import { kunThreadAgentRecoveryPath } from '@shared/kun-endpoints'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { useChatStore } from '../../store/chat-store'
import { AgentRecoveryNotice, type Recovery } from './AgentRecoveryNotice'

export function ThreadAgentRecovery({ threadId }: { threadId: string }) {
  const path = kunThreadAgentRecoveryPath(threadId)
  const [state, setState] = useState<Recovery | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    void rendererRuntimeClient.runtimeRequest(path, 'GET', undefined, { signal: controller.signal, priority: 'background' })
      .then(result => {
        if (!controller.signal.aborted && result.ok) setState(JSON.parse(result.body).recovery ?? null)
      }).catch(() => { /* An unavailable or older runtime grants no continuation. */ })
    return () => controller.abort()
  }, [path])
  if (!state) return null
  return <AgentRecoveryNotice key={`${state.sourceTurnId}:${state.revision}`} recovery={state} onContinue={async action => {
    const current = useChatStore.getState()
    if (current.activeThreadId !== threadId || current.busy) return
    try {
      const result = await rendererRuntimeClient.runtimeRequest(path, 'POST', JSON.stringify({
        sourceTurnId: state.sourceTurnId, revision: state.revision, action
      }), { priority: 'foreground' })
      if (!result.ok) throw new Error('Agent recovery not confirmed')
    } finally {
      const store = useChatStore.getState()
      if (store.activeThreadId === threadId && !store.busy) await store.recoverActiveTurn()
    }
  }} />
}
