import { Component, lazy, Suspense, type ErrorInfo, type ReactElement, type ReactNode } from 'react'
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

  const resetKey = `${safeMarkdown ? 'safe' : 'rich'}:${effectiveStreaming ? '1' : '0'}:${text}`

  if (safeMarkdown) return (
    <AssistantMarkdownErrorBoundary resetKey={resetKey} className={className} fallbackText={fallbackText}>
      <Suspense fallback={<div className={className} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</div>}>
        <LazyPassiveAssistantMarkdown text={text} className={className} />
      </Suspense>
    </AssistantMarkdownErrorBoundary>
  )

  return (
    <AssistantMarkdownErrorBoundary resetKey={resetKey} className={className} fallbackText={fallbackText}>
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
    </AssistantMarkdownErrorBoundary>
  )
}
