import './asset-path'
import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@modelcontextprotocol/ext-apps'
import '@excalidraw/excalidraw/index.css'
import './canvas-app.css'
import { CanvasEditor, type ToolResult } from './CanvasEditor'

const CANVAS_ERROR_STRINGS = {
  en: { title: 'Canvas hit a problem', retry: 'Retry' },
  zh: { title: '画布出了点问题', retry: '重试' }
} as const

class CanvasAppErrorBoundary extends Component<
  { locale: 'zh' | 'en'; children: ReactNode },
  { error: Error | null; attempt: number }
> {
  state = { error: null as Error | null, attempt: 0 }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[CanvasAppErrorBoundary] render error:', error, info.componentStack)
  }

  private retry = (): void => {
    this.setState((state) => ({ error: null, attempt: state.attempt + 1 }))
  }

  override render(): ReactNode {
    if (!this.state.error) {
      return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>
    }
    const copy = CANVAS_ERROR_STRINGS[this.props.locale]
    const message = (this.state.error.message || String(this.state.error)).slice(0, 240)
    return (
      <div
        role="alert"
        style={{
          height: '100%',
          minHeight: 240,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 12,
          padding: 24,
          textAlign: 'center',
          fontFamily: 'system-ui, sans-serif'
        }}
      >
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{copy.title}</h2>
        {message ? (
          <p style={{ margin: 0, maxWidth: 420, fontSize: 13, opacity: 0.75, wordBreak: 'break-word' }}>{message}</p>
        ) : null}
        <button
          type="button"
          onClick={this.retry}
          style={{
            borderRadius: 999,
            border: '1px solid currentColor',
            background: 'transparent',
            padding: '6px 16px',
            fontSize: 13,
            fontWeight: 500,
            cursor: 'pointer'
          }}
        >
          {copy.retry}
        </button>
      </div>
    )
  }
}

/**
 * Built-in Kun canvas MCP App. The page talks to the host only through the
 * official MCP Apps SDK; documents live in the canvas MCP server.
 */
async function main(): Promise<void> {
  const app = new App(
    { name: 'kun-canvas', version: '1.0.0' },
    { availableDisplayModes: ['fullscreen', 'inline'] },
    { autoResize: false }
  )
  // Keep the latest tool result from before the editor mounted; the host sends
  // the initial result right after the handshake.
  let latest: ToolResult | null = null
  const listeners = new Set<(result: ToolResult) => void>()
  app.addEventListener('toolresult', (params) => {
    latest = params
    for (const listener of listeners) listener(params)
  })
  const subscribeToolResult = (listener: (result: ToolResult) => void): (() => void) => {
    listeners.add(listener)
    if (latest) listener(latest)
    return () => listeners.delete(listener)
  }
  await app.connect()
  if (app.getHostContext()?.displayMode !== 'fullscreen') void app.sendSizeChanged({ height: 560 })
  const locale = (app.getHostContext()?.locale ?? navigator.language).toLowerCase().startsWith('zh') ? 'zh' : 'en'
  const root = document.getElementById('root')
  if (root) {
    createRoot(root).render(
      <CanvasAppErrorBoundary locale={locale}>
        <CanvasEditor app={app} subscribeToolResult={subscribeToolResult} />
      </CanvasAppErrorBoundary>
    )
  }
}

void main()
