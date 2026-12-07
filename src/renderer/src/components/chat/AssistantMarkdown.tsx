import type { ReactElement } from 'react'
import { lazy, Suspense } from 'react'
import { useLiveAssistantStreaming } from './live-assistant-streaming'
import { loadAssistantMarkdownRenderer } from '../../lib/assistant-markdown-loader'

const LazyStreamdownAssistant = lazy(() =>
  loadAssistantMarkdownRenderer().then((module) => ({ default: module.StreamdownAssistant }))
)

const LazyPassiveAssistantMarkdown = lazy(() =>
  import('./PassiveAssistantMarkdown').then((module) => ({ default: module.PassiveAssistantMarkdown }))
)

export function stripHtmlComments(text: string): string {
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
}

export function AssistantMarkdown({
  text,
  streaming,
  className,
  hideHtmlComments = false,
  plainText = false,
  safeMarkdown = false
}: {
  text: string
  streaming: boolean
  className?: string
  hideHtmlComments?: boolean
  plainText?: boolean
  safeMarkdown?: boolean
}): ReactElement {
  // The bubble's presentation gate keeps catch-up replay out of the
  // typewriter. The context also covers nested Markdown rendered by it.
  const liveStreaming = useLiveAssistantStreaming()
  const effectiveStreaming = streaming && liveStreaming
  const fallbackText = hideHtmlComments ? stripHtmlComments(text) : text

  if (plainText) return <div className={className} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</div>

  if (safeMarkdown) return (
    <Suspense fallback={<div className={className} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</div>}>
      <LazyPassiveAssistantMarkdown text={text} className={className} />
    </Suspense>
  )

  return (
    <Suspense
      fallback={
        <div className={className}>
          {fallbackText}
        </div>
      }
    >
      <LazyStreamdownAssistant
        // Switching from hidden catch-up to live output must establish a new
        // typewriter baseline at the already-rendered text length. Otherwise
        // the hook retains its pre-catch-up cursor and re-types the backlog.
        key={effectiveStreaming ? 'streaming' : 'settled'}
        text={text}
        streaming={effectiveStreaming}
        className={className}
        hideHtmlComments={hideHtmlComments}
      />
    </Suspense>
  )
}
