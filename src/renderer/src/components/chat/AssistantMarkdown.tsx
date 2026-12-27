import { FreshAnswer } from './stream-prose-mode'
import { Component, lazy, Suspense, useContext, useState, type ErrorInfo, type ReactElement, type ReactNode } from 'react'
import { StreamDecodeScope } from './StreamDecodeScope'
import { renderPacedPlainNodes } from './StreamedInlineText'
import { useAssistantTextReveal } from './use-assistant-text-reveal'
import { useLiveAssistantStreaming } from './live-assistant-streaming'
import { loadAssistantMarkdownRenderer } from '../../lib/assistant-markdown-loader'

type ErrorBoundaryProps = {
  resetKey: string
  className?: string
  fallbackText: string
  children: ReactNode
}

type ErrorBoundaryState = {
  hasError: boolean
}

class AssistantMarkdownErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[AssistantMarkdown] render error:', error, info.componentStack)
    if (typeof window !== 'undefined' && typeof window.kunGui?.logError === 'function') {
      void window.kunGui.logError('renderer', 'AssistantMarkdown render error', {
        name: error.name,
        message: error.message,
        stack: error.stack,
        componentStack: info.componentStack
      }).catch(() => undefined)
    }
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false })
    }
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div
          className={this.props.className}
          data-assistant-plain="true"
          style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
        >
          {this.props.fallbackText}
        </div>
      )
    }
    return this.props.children
  }
}

const LazyStreamdownAssistant = lazy(() =>
  loadAssistantMarkdownRenderer().then((module) => ({ default: module.StreamdownAssistant }))
)

const LazyPassiveAssistantMarkdown = lazy(() =>
  import('./PassiveAssistantMarkdown').then((module) => ({ default: module.PassiveAssistantMarkdown }))
)

export function stripHtmlComments(text: string): string {
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
}

function PassiveOutput({ text, streaming, className, plainText, decode }: {
  text: string
  streaming: boolean
  className?: string
  plainText: boolean
  decode: boolean
}): ReactElement {
  // Pace before Suspense so neither loading nor error fallback exposes the backlog.
  const { text: paced, fade } = useAssistantTextReveal(text, streaming, { unit: 'grapheme' })
  const revealing = streaming || paced !== text || fade !== null
  const literal = (
    <div className={className} data-assistant-plain="true" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {renderPacedPlainNodes(paced, fade)}
    </div>
  )
  const output = plainText ? literal : (
    <AssistantMarkdownErrorBoundary resetKey={`safe:${streaming}:${paced}`} className={className} fallbackText={paced}>
      <Suspense fallback={literal}>
        <LazyPassiveAssistantMarkdown text={paced} fade={fade} revealing={revealing} className={className} />
      </Suspense>
    </AssistantMarkdownErrorBoundary>
  )
  return decode && revealing ? <StreamDecodeScope>{output}</StreamDecodeScope> : output
}

export function AssistantMarkdown({
  text,
  streaming,
  className,
  hideHtmlComments = false,
  plainText = false,
  safeMarkdown = false,
  decode = false
}: {
  text: string
  streaming: boolean
  className?: string
  hideHtmlComments?: boolean
  plainText?: boolean
  safeMarkdown?: boolean
  decode?: boolean
}): ReactElement {
  // The bubble's presentation gate keeps catch-up replay out of the
  // typewriter. The context also covers nested Markdown rendered by it.
  const liveStreaming = useLiveAssistantStreaming()
  const effectiveStreaming = streaming && liveStreaming
  const fresh = useContext(FreshAnswer)
  const fallbackText = hideHtmlComments ? stripHtmlComments(text) : text

  // Only entering live mode needs a fresh baseline. Ending must keep the cursor.
  const [phase, setPhase] = useState({ live: effectiveStreaming, epoch: 0 })
  if (phase.live !== effectiveStreaming) {
    setPhase({ live: effectiveStreaming, epoch: phase.epoch + Number(effectiveStreaming) })
  }

  if (plainText || safeMarkdown) return (
    <PassiveOutput key={phase.epoch} text={text} streaming={effectiveStreaming}
      className={className} plainText={plainText} decode={decode} />
  )

  const resetKey = `rich:${effectiveStreaming ? '1' : '0'}:${text}`

  return (
    <AssistantMarkdownErrorBoundary resetKey={resetKey} className={className} fallbackText={fallbackText}>
      <Suspense
        fallback={fresh && effectiveStreaming ? null :
          <div className={className} data-assistant-plain="true">
            {fallbackText}
          </div>
        }
      >
        <LazyStreamdownAssistant
          // Switching from hidden catch-up to live output must establish a new
          // typewriter baseline at the already-rendered text length. Otherwise
          // the hook retains its pre-catch-up cursor and re-types the backlog.
          key={phase.epoch}
          decode={decode}
          text={text}
          streaming={effectiveStreaming}
          className={className}
          hideHtmlComments={hideHtmlComments}
        />
      </Suspense>
    </AssistantMarkdownErrorBoundary>
  )
}
