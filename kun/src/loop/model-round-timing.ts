import type { ModelStreamChunk, WireTimingObserver } from '../ports/model-client.js'

const ms = (start: number, end: number) => Math.round((end - start) * 100) / 100

/** One monotonic clock per round. No extra events, timers, retained chunks or request data. */
export class ModelRoundTiming {
  private readonly start = performance.now()
  private dispatches = 0
  private firstDispatch?: number
  private lastDispatch?: number
  private response?: number
  private connectMs?: number
  private content?: number
  private text?: number
  private textCommit?: number

  // A retry replaces the previous response boundary. A late response from an
  // abandoned attempt must not be paired with another attempt's content.
  readonly onDispatch: WireTimingObserver = (connectMs) => {
    const attempt = ++this.dispatches
    this.lastDispatch = performance.now()
    this.firstDispatch ??= this.lastDispatch
    this.connectMs = connectMs
    this.response = undefined
    return () => {
      if (attempt === this.dispatches) this.response ??= performance.now()
    }
  }

  observe(chunk: ModelStreamChunk): void {
    if (this.text !== undefined) return
    if (chunk.kind === 'assistant_text_delta' && chunk.text) {
      this.text = performance.now()
      this.content ??= this.text
    } else if (this.content === undefined && ((chunk.kind === 'assistant_reasoning_delta' && chunk.text) ||
        chunk.kind === 'tool_call_delta' || chunk.kind === 'tool_call_complete' || chunk.kind === 'image_generation_complete')) {
      this.content = performance.now()
    }
  }

  committedText(): void {
    this.textCommit ??= performance.now()
  }

  summary() {
    const { start, firstDispatch, lastDispatch, response, content, text, textCommit } = this
    return {
      ...(firstDispatch !== undefined ? { wireAttempts: this.dispatches, preWireMs: ms(start, firstDispatch) } : {}),
      ...(this.connectMs !== undefined ? { connectMs: this.connectMs } : {}),
      ...(response !== undefined && lastDispatch !== undefined && (content === undefined || response <= content)
        ? { wireToResponseMs: ms(lastDispatch, response) } : {}),
      ...(content !== undefined && response !== undefined && response <= content
        ? { responseToContentMs: ms(response, content) } : {}),
      ...(content !== undefined ? { firstContentMs: ms(start, content) } : {}),
      ...(text !== undefined && textCommit !== undefined ? { textCommitMs: ms(text, textCommit) } : {})
    }
  }
}
