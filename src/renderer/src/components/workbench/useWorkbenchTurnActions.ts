import { useCallback, useEffect, useRef } from 'react'
import type { WorkbenchChatStageProps } from './WorkbenchChatStage'

export type WorkbenchTurnActions = Pick<
  WorkbenchChatStageProps,
  'onBuildPlan' | 'onOpenPlan' | 'onOpenChanges' | 'onReviewChanges'
>

/**
 * The message timeline memoises historical turns on these four prop identities,
 * but the plan controller returns a fresh `buildGuiPlan` on every render. Keep
 * one identity per action while dispatching to the latest handler.
 */
export function useWorkbenchTurnActions(actions: WorkbenchTurnActions): WorkbenchTurnActions {
  const latest = useRef(actions)
  useEffect(() => {
    latest.current = actions
  })

  const onBuildPlan = useCallback<WorkbenchTurnActions['onBuildPlan']>((orchestration, meta) => {
    latest.current.onBuildPlan(orchestration, meta)
  }, [])
  const onOpenPlan = useCallback<WorkbenchTurnActions['onOpenPlan']>((meta) => {
    latest.current.onOpenPlan(meta)
  }, [])
  const onOpenChanges = useCallback<WorkbenchTurnActions['onOpenChanges']>(() => {
    latest.current.onOpenChanges()
  }, [])
  const onReviewChanges = useCallback<WorkbenchTurnActions['onReviewChanges']>(() => {
    latest.current.onReviewChanges()
  }, [])

  return { onBuildPlan, onOpenPlan, onOpenChanges, onReviewChanges }
}
