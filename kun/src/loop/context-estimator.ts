import type { TurnItem } from '../contracts/items.js'
import {
  IMAGE_TOOL_RESULT_TOKEN_ESTIMATE,
  extractToolResultImages,
  isModelVisibleImageOutput,
  toolResultTextWithoutImages
} from './tool-result-image.js'

/**
 * Token estimator for compaction decisions.
 *
 * The estimator prefers reported usage when available. When it must
 * approximate from text, it counts CJK and other wide characters as
 * roughly one token each and packs runs of ASCII at ~4 chars/token.
 * This avoids the severe under-counting that a naive `length / 4`
 * heuristic produces for Chinese/Japanese/Korean text, which is the
 * dominant language for many users of this app. Accurate estimates are
 * what let compaction trigger *before* the real context window is
 * exceeded rather than after.
 */
export class ContextEstimator {
  private readonly charsPerToken: number
  private readonly textCounts = new WeakMap<TurnItem, { text: string; tokens: number }>()

  constructor(charsPerToken = 4) {
    this.charsPerToken = Math.max(1, charsPerToken)
  }

  estimateItem(item: TurnItem): number {
    const text = this.collectText(item)
    // Reuse large string fields only. Never pin a serialized object or trust
    // item id/status: streams and edits may update the same item in place.
    const reusable = text?.length >= 256 && item.kind !== 'tool_call' && item.kind !== 'review' &&
      item.kind !== 'approval' && (item.kind !== 'tool_result' || typeof item.output === 'string')
    if (reusable) {
      const previous = this.textCounts.get(item)
      if (previous?.text === text) return previous.tokens
    }
    let tokens = this.estimateText(text)
    if (item.kind === 'tool_result') {
      // Forwarded screenshots cost a bounded vision-token amount, not the
      // length of their base64 (which `collectText` already drops).
      tokens += extractToolResultImages(item.output).length * IMAGE_TOOL_RESULT_TOKEN_ESTIMATE
    }
    tokens = Math.max(1, tokens)
    if (reusable) this.textCounts.set(item, { text, tokens })
    else this.textCounts.delete(item)
    return tokens
  }

  estimateItems(items: TurnItem[], start = 0, end = items.length): number {
    let sum = 0
    for (let index = start; index < end; index++) sum += this.estimateItem(items[index])
    return sum
  }

  /**
   * Estimate tokens for a raw string. ASCII bytes are packed at
   * `charsPerToken` per token; non-ASCII characters (CJK, emoji, etc.)
   * count as ~1 token each, except zero-width combining marks.
   */
  estimateText(text: string): number {
    if (!text) return 0
    // A single ASCII run (common for source, JSON and command logs) has
    // no Unicode boundaries. Avoid the JS per-code-unit loop for long runs.
    if (text.length >= 256 && !/[\u0080-\uffff]/.test(text)) return Math.ceil(text.length / this.charsPerToken)
    let asciiRun = 0
    let tokens = 0
    const flushAscii = (): void => {
      if (asciiRun > 0) {
        tokens += Math.ceil(asciiRun / this.charsPerToken)
        asciiRun = 0
      }
    }
    const length = text.length
    for (let index = 0; index < length; index += 1) {
      const code = text.charCodeAt(index)
      if (code <= 0x7f) {
        asciiRun += 1
        continue
      }
      flushAscii()
      if (code >= 0xd800 && code <= 0xdbff && index + 1 < length) {
        const low = text.charCodeAt(index + 1)
        if (low >= 0xdc00 && low <= 0xdfff) index += 1
        tokens += 1
        continue
      }
      if (!isCombiningMarkCode(code)) tokens += 1
    }
    flushAscii()
    return tokens
  }

  private collectText(item: TurnItem): string {
    switch (item.kind) {
      case 'user_message':
      case 'goal_context':
      case 'model_context':
      case 'interruption_note':
      case 'assistant_text':
      case 'assistant_reasoning':
        return item.text
      case 'runtime_context_source':
        return item.content
      case 'tool_call':
        return `${item.toolName} ${JSON.stringify(item.arguments)}`
      case 'tool_result':
        if (isModelVisibleImageOutput(item.output)) return toolResultTextWithoutImages(item.output)
        return typeof item.output === 'string' ? item.output : JSON.stringify(item.output)
      case 'approval':
        return `${item.toolName} ${item.summary}`
      case 'user_input':
        return item.prompt
      case 'compaction':
        return item.summary
      case 'context_window':
        return ''
      case 'review':
        return `${item.title} ${item.reviewText ?? ''} ${item.output ? JSON.stringify(item.output) : ''}`
      case 'error':
        return item.message
    }
  }
}

function isCombiningMarkCode(code: number): boolean {
  return (code >= 0x0300 && code <= 0x036f) || (code >= 0xfe00 && code <= 0xfe0f)
}
