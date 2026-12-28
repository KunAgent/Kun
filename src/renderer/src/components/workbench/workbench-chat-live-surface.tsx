import { useMemo, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import type { ChatBlock } from '../../agent/types'
import { FloatingComposer } from '../chat/FloatingComposer'
import { LazyMessageTimeline } from '../chat/LazyMessageTimeline'
import { useTaskReportSlot } from '../chat/TaskReportCards'
import { DevPreviewLaunchCard } from '../DevPreviewLaunchCard'
import { useDevPreviewRequestStore } from '../../lib/dev-preview-request'
import { extractLatestTurnDevPreviewUrls } from '../../lib/dev-preview-detection'
import { useActiveComposerDraft, useDraftField } from '../../store/composer-draft-store'
import {
  useWorkbenchLiveAssistant,
  useWorkbenchLiveReasoning
} from './workbench-live-text'

type LiveComposerProps = Omit<ComponentProps<typeof FloatingComposer>, 'input' | 'setInput'>

/**
 * Owns the workbench composer draft subscription: the shell no longer holds the
 * draft, so typing re-renders only this composer and not the workbench tree.
 */
export function ChatComposerSurface({
  composerProps,
  emptyTaskLayout
}: {
  composerProps: LiveComposerProps
  emptyTaskLayout: boolean
}): ReactElement {
  const [input, setInput] = useDraftField(useActiveComposerDraft(), 'text')
  return (
    <FloatingComposer
      {...composerProps}
      input={input}
      setInput={setInput}
      emptyTaskLayout={emptyTaskLayout}
    />
  )
}

function latestTurnBlocks(blocks: ChatBlock[]): ChatBlock[] {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    if (blocks[index]?.kind === 'user') return blocks.slice(index)
  }
  return []
}

/**
 * Mid-stream dev preview: the assistant can advertise a local server URL before
 * the turn's blocks are committed, so this stays on the live text.
 */
function useLiveDevPreviewUrl(blocks: ChatBlock[]): string | null {
  const liveAssistant = useWorkbenchLiveAssistant()
  const requestedUrl = useDevPreviewRequestStore((state) => state.url)
  const detectedUrl = useMemo(() => {
    const latestTurn = latestTurnBlocks(blocks)
    if (latestTurn.length === 0) return null
    const liveText = liveAssistant.trim()
    const scanned: ChatBlock[] = liveText
      ? [...latestTurn, { kind: 'assistant', id: '__live-assistant-dev-preview', text: liveAssistant }]
      : latestTurn
    return extractLatestTurnDevPreviewUrls(scanned)[0] ?? null
  }, [blocks, liveAssistant])
  return requestedUrl ?? detectedUrl
}

type ChatTimelineProps = Omit<
  ComponentProps<typeof LazyMessageTimeline>,
  'live' | 'liveReasoning' | 'devPreviewCard'
> & {
  blocks: ChatBlock[]
  devPreviewEnabled: boolean
  devPreviewOpened: boolean
  onOpenDevPreview: () => void
  fallback: ReactNode
}

/**
 * Narrow live-text subscriber for the conversation timeline. Only this subtree
 * re-renders per streamed token; memoised historical turns stay untouched.
 */
export function ChatTimelineSurface({
  blocks,
  devPreviewEnabled,
  devPreviewOpened,
  onOpenDevPreview,
  fallback,
  ...timelineProps
}: ChatTimelineProps): ReactElement {
  const live = useWorkbenchLiveAssistant()
  const liveReasoning = useWorkbenchLiveReasoning()
  const devPreviewUrl = useLiveDevPreviewUrl(blocks)
  const devPreviewCard = useMemo(
    () => devPreviewEnabled && devPreviewUrl
      ? <DevPreviewLaunchCard url={devPreviewUrl} opened={devPreviewOpened} onOpen={onOpenDevPreview} />
      : null,
    [devPreviewEnabled, devPreviewUrl, devPreviewOpened, onOpenDevPreview]
  )
  const trailingCard = useTaskReportSlot(timelineProps.activeThreadId ?? null, devPreviewCard)
  return (
    <LazyMessageTimeline
      {...timelineProps}
      fallback={fallback}
      blocks={blocks}
      live={live}
      liveReasoning={liveReasoning}
      devPreviewCard={trailingCard}
    />
  )
}
