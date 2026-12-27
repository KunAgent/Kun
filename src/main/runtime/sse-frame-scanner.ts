export const MAX_SSE_FRAME_BUFFER_BYTES = 5 * 1024 * 1024

/** One scanner per response. Only a possible delimiter prefix crosses the scan
 * cursor; the rest of an incomplete frame is counted once and joined on emit. */
export class SseFrameScanner {
  private readonly decoder = new TextDecoder()
  private prefix = ''
  private pending = ''
  private pendingBytes = 0

  public *push(chunk: Uint8Array): Generator<string> {
    const text = this.prefix + this.decoder.decode(chunk, { stream: true })
    let start = 0
    // A single forward search, even if the entire chunk uses just one ending.
    for (const match of text.matchAll(/\n\n|\r\n\r\n/g)) {
      this.append(text.slice(start, match.index))
      yield this.take()
      start = match.index + match[0].length
    }
    const rest = text.slice(start)
    this.prefix = /(?:\r\n\r?|\r|\n)$/.exec(rest.slice(-3))?.[0] ?? ''
    this.append(rest.slice(0, rest.length - this.prefix.length))
  }

  finish(): string {
    this.append(this.prefix + this.decoder.decode())
    this.prefix = ''
    return this.take().trim()
  }

  private append(part: string): void {
    this.pendingBytes += Buffer.byteLength(part, 'utf8')
    if (this.pendingBytes > MAX_SSE_FRAME_BUFFER_BYTES) {
      throw Object.assign(new Error(`SSE frame exceeds ${MAX_SSE_FRAME_BUFFER_BYTES} bytes`), {
        code: 'replay_stream_error' as const
      })
    }
    this.pending += part
  }

  private take(): string {
    const block = this.pending
    this.pending = ''
    this.pendingBytes = 0
    return block
  }
}
