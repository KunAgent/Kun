const HEADER_LIMIT = 16 * 1024
const BODY_LIMIT = 64 * 1024 * 1024
const END_OF_HEADER = Buffer.from('\r\n\r\n')

/** Byte-oriented framing: don't rescan/copy the full body on each pipe read. */
export class LspFrameReader {
  private readonly header = Buffer.allocUnsafe(HEADER_LIMIT)
  private headerSize = 0
  private body?: Buffer
  private received = 0

  push(chunk: Buffer, emit: (body: Buffer) => void): void {
    let offset = 0
    while (offset < chunk.length) {
      if (!this.body) {
        const previous = this.headerSize
        this.headerSize += chunk.copy(this.header, previous, offset)
        const bytes = this.header.subarray(0, this.headerSize)
        const end = bytes.indexOf(END_OF_HEADER, Math.max(0, previous - 3))
        if (end < 0) {
          if (this.headerSize === HEADER_LIMIT) throw new Error('LSP header too large')
          return
        }
        offset += end + END_OF_HEADER.length - previous
        this.headerSize = 0
        const length = /^Content-Length:[ \t]*(\d+)[ \t]*$/im.exec(bytes.toString('ascii', 0, end))
        if (!length) continue // Skip a malformed header as before.
        const size = Number(length[1])
        if (size > BODY_LIMIT) throw new Error('LSP message too large')
        if (size === 0) continue
        if (size <= chunk.length - offset) {
          emit(chunk.subarray(offset, offset + size))
          offset += size
          continue
        }
        this.body = Buffer.allocUnsafe(size)
      }
      const copied = chunk.copy(this.body, this.received, offset)
      this.received += copied
      offset += copied
      if (this.received === this.body.length) {
        const body = this.body
        this.received = 0
        this.body = undefined
        emit(body)
      }
    }
  }
}
