import { useEffect, useState } from 'react'
import { getProvider } from '../../agent/registry'
import type { FastContextStep } from '../../agent/fast-context-steps'

const POLL_MS = 1_200

type Snapshot = { childId: string; steps: FastContextStep[]; settled: boolean; failed: boolean }
const EMPTY_STEPS: FastContextStep[] = []

export function useFastContextSteps(childId: string | undefined, open: boolean, active: boolean, onScreen: boolean): {
  steps: FastContextStep[]
  loading: boolean
  failed: boolean
  reload: () => void
} {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [reloadKey, setReloadKey] = useState(0)
  const current = snapshot?.childId === childId ? snapshot : undefined
  const settled = current?.settled === true && !current.failed

  useEffect(() => {
    if (!childId || !open || !onScreen || (!active && settled)) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async (): Promise<void> => {
      try {
        const detail = await getProvider().getThreadDetail(childId, {
          signal: controller.signal, priority: 'background', includeFastContextSteps: true
        })
        if (controller.signal.aborted) return
        setSnapshot({ childId, steps: detail.fastContextSteps ?? [], settled: !active, failed: false })
      } catch {
        if (controller.signal.aborted) return
        setSnapshot((prev) => ({ childId, steps: prev?.childId === childId ? prev.steps : [], settled: !active, failed: true }))
      }
      if (active && !controller.signal.aborted) timer = setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => {
      controller.abort()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [childId, open, active, onScreen, reloadKey, settled])

  return {
    steps: current?.steps ?? EMPTY_STEPS,
    loading: Boolean(childId && !current),
    failed: current?.failed ?? false,
    reload: () => {
      setSnapshot((prev) => prev ? { ...prev, settled: false, failed: false } : prev)
      setReloadKey((key) => key + 1)
    }
  }
}
