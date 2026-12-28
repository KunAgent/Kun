import { useEffect, type RefObject } from 'react'
import { stableTurnKey, type Turn } from './message-timeline-turns'
import {
  activeTimelineTurnKey, timelineJumpPreviewMetadata, timelineJumpRailLeft, timelineJumpRailPreviewLeft,
  turnPreview, turnResponsePreview, type TimelineJumpPreviewMetadata
} from './message-timeline-jump-preview'

export type TimelineJumpAnchor = TimelineJumpPreviewMetadata & {
  key: string
  index: number
  title: string
  watchFollowUp?: boolean
  prompt: string
}

export function timelineJumpAnchors(
  turns: readonly Turn[], hiddenTurnCount: number, questionLabel: (index: number) => string,
  watchIdentity?: string
): TimelineJumpAnchor[] {
  const anchors: TimelineJumpAnchor[] = []
  let index = 0
  turns.forEach((turn, turnIndex) => {
    if (!turn.user) return
    index++
    if (turnIndex < hiddenTurnCount) return
    const key = stableTurnKey(turn, turnIndex)
    const watchFollowUp = Boolean(turn.user.meta?.watchAction)
    const fallback = watchFollowUp && watchIdentity ? watchIdentity : questionLabel(index)
    const summary = turn.user.meta?.displayText?.trim()
    anchors.push({
      key, index,
      ...(watchFollowUp ? { watchFollowUp } : {}),
      title: watchFollowUp ? fallback : turnPreview(turn, fallback),
      prompt: turnResponsePreview(turn, watchFollowUp && summary ? summary : fallback),
      ...timelineJumpPreviewMetadata(turn)
    })
  })
  return anchors
}

export function useTimelineJumpRail({ containerRef, turnRefMap, visibleTurnAnchors, setActiveTurnKey, setJumpRailLayout }: {
  containerRef: RefObject<HTMLDivElement | null>
  turnRefMap: RefObject<Map<string, HTMLDivElement>>
  visibleTurnAnchors: Array<{ key: string }>
  setActiveTurnKey: (key: string | null) => void
  setJumpRailLayout: (layout: { railLeft: number; previewLeft: number } | null) => void
}): void {
  useEffect(() => {
    const container = containerRef.current
    if (!container || visibleTurnAnchors.length === 0) {
      setActiveTurnKey(null)
      return
    }
    let frame: number | null = null
    const update = (): void => {
      frame = null
      if (container.scrollHeight - container.scrollTop - container.clientHeight <= 2) {
        setActiveTurnKey(visibleTurnAnchors.at(-1)?.key ?? null)
        return
      }
      const containerTop = container.getBoundingClientRect().top
      const positions = visibleTurnAnchors.flatMap((anchor) => {
        const node = turnRefMap.current.get(anchor.key)
        return node ? [{ key: anchor.key, top: node.getBoundingClientRect().top - containerTop }] : []
      })
      setActiveTurnKey(activeTimelineTurnKey(positions))
    }
    const schedule = (): void => {
      if (frame === null) frame = window.requestAnimationFrame(update)
    }
    container.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    schedule()
    return () => {
      container.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [visibleTurnAnchors, containerRef, turnRefMap, setActiveTurnKey])

  useEffect(() => {
    const container = containerRef.current
    if (!container || visibleTurnAnchors.length === 0) {
      setJumpRailLayout(null)
      return
    }
    const update = (): void => {
      const width = container.clientWidth
      const railLeft = timelineJumpRailLeft(width)
      setJumpRailLayout({
        railLeft,
        previewLeft: timelineJumpRailPreviewLeft(railLeft, width)
      })
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(container)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [visibleTurnAnchors.length, containerRef, setJumpRailLayout])

}
