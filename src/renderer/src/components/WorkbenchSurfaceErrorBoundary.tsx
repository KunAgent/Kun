import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react'
import i18n from 'i18next'

export type WorkbenchSurfaceErrorBoundaryProps = {
  /** Resets the error state automatically when switching tabs, files, or panels. */
  resetKey: string
  surface: string
  onClose?: () => void
  className?: string
  children?: ReactNode
}

type State = {
  error: Error | null
  attempt: number
}

/**
 * Isolates heavy workbench surfaces (file previews, Office/PDF viewers, right-panel tabs,
 * and whiteboards) so a localized render error degrades only that surface instead of
 * escalating to AppErrorBoundary and crashing the whole workbench.
 */
export class WorkbenchSurfaceErrorBoundary extends Component<WorkbenchSurfaceErrorBoundaryProps, State> {
  state: State = { error: null, attempt: 0 }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[WorkbenchSurfaceErrorBoundary:${this.props.surface}] render error:`, error, info.componentStack)
    if (typeof window !== 'undefined' && typeof window.kunGui?.logError === 'function') {
      void window.kunGui.logError('renderer', `Surface render error (${this.props.surface})`, {
        surface: this.props.surface,
        name: error.name,
        message: error.message,
        stack: error.stack,
        componentStack: info.componentStack
      }).catch(() => undefined)
    }
  }

  override componentDidUpdate(prevProps: WorkbenchSurfaceErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null })
    }
  }

  private retry = (): void => {
    this.setState((state) => ({ error: null, attempt: state.attempt + 1 }))
  }

  override render(): ReactNode {
    if (!this.state.error) {
      return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>
    }
    const rawMessage = this.state.error.message || String(this.state.error)
    const boundedMessage = rawMessage.slice(0, 240)
    return (
      <div
        role="alert"
        data-surface-error-boundary={this.props.surface}
        className={
          this.props.className ??
          'flex h-full min-h-0 w-full flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center'
        }
      >
        <h2 className="text-[15px] font-semibold text-ds-ink">
          {i18n.t('appErrorTitle', { defaultValue: 'Something went wrong' }) || 'Something went wrong'}
        </h2>
        {boundedMessage ? (
          <p className="max-w-md break-words text-[13px] leading-5 text-ds-muted">{boundedMessage}</p>
        ) : null}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={this.retry}
            className="rounded-full bg-ds-hover px-5 py-2 text-[13px] font-medium text-ds-ink transition hover:opacity-85"
          >
            {i18n.t('writeEditorErrorRetry', { defaultValue: 'Retry' }) || 'Retry'}
          </button>
          {this.props.onClose ? (
            <button
              type="button"
              onClick={this.props.onClose}
              className="rounded-full border border-ds-border px-5 py-2 text-[13px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              {i18n.t('close', { defaultValue: 'Close' }) || 'Close'}
            </button>
          ) : null}
        </div>
      </div>
    )
  }
}
