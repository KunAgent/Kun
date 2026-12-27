import { StringDecoder } from 'node:string_decoder'

/** LF framing for native and ACP stdout. Search and count only new text:
 * rescanning the entire unfinished frame on every pipe read is quadratic
 * for attachment echoes and large tool results. A split CRLF is one delimiter.
 */
export class AgentLineFramer {
  private readonly decoder = new StringDecoder('utf8')
  private readonly parts: string[] = []
  private bytes = 0
  private skipping = false
  private stopped = false

  constructor(
    private readonly maxBytes: number,
    private readonly onLine: (line: string) => void,
    private readonly onOversize: () => void
  ) {}

  get partial(): string { return this.parts.join('') }

  close(): void {
    this.stopped = true
    this.parts.length = 0
  }

  push(chunk: Buffer | string): void {
    if (this.stopped) return
    const text = typeof chunk === 'string' ? chunk : this.decoder.write(chunk)
    let start = 0
    while (!this.stopped && start < text.length) {
      const end = text.indexOf('\n', start)
      if (this.skipping) {
        // Discard the remainder of the *same* rejected line, not just one
        // packet. Its suffix must never become an independent notification.
        if (end < 0) return
        this.skipping = false
      } else {
        const piece = text.slice(start, end < 0 ? text.length : end)
        const bytes = this.bytes + Buffer.byteLength(piece)
        const cr = (piece || this.parts.at(-1))?.endsWith('\r')
        if (bytes > this.maxBytes + (cr ? 1 : 0)) {
          this.parts.length = 0
          this.bytes = 0
          this.skipping = end < 0
          this.onOversize()
        } else if (end < 0) {
          this.parts.push(piece)
          this.bytes = bytes
          return
        } else {
          if (this.parts.length) this.parts.push(piece)
          const line = this.parts.length ? this.parts.join('') : piece
          this.parts.length = 0
          this.bytes = 0
          this.onLine(cr ? line.slice(0, -1) : line)
        }
      }
      start = end + 1
    }
  }
}
