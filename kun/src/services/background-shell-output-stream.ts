import type { Writable } from 'node:stream'

/** A single pressure signal shared by stdout and stderr. Failure unblocks both
 * readers, but never makes an incomplete log look like a successful write. */
export class ShellOutputStream {
  private pressure?: Promise<void>
  private release?: () => void
  private readonly closed: Promise<void>
  private ending = false
  error?: Error

  constructor(private readonly stream: Writable) {
    // Keep this listener even after finish: autoClose can still report EIO.
    stream.on('error', error => this.fail(error))
    stream.on('drain', () => this.resume())
    this.closed = new Promise(resolve => {
      stream.once('close', () => {
        if (!stream.writableFinished) this.fail(new Error('shell output closed before finish'))
        this.resume()
        resolve()
      })
    })
  }

  private resume(): void {
    this.release?.()
    this.release = undefined
    this.pressure = undefined
  }

  fail(error: unknown): void {
    this.error ??= error instanceof Error ? error : new Error(String(error))
    this.resume()
    if (!this.stream.destroyed) this.stream.destroy()
  }

  write(chunk: Buffer): Promise<void> | undefined {
    if (this.error || this.ending) return
    try {
      if (!this.stream.write(chunk) && !this.error && !this.stream.destroyed) {
        this.pressure ??= new Promise(resolve => { this.release = resolve })
      }
    } catch (error) {
      this.fail(error)
    }
    return this.pressure
  }

  close(): Promise<void> {
    if (!this.ending) {
      this.ending = true
      try {
        if (!this.stream.destroyed && !this.stream.writableEnded) this.stream.end()
      } catch (error) {
        this.fail(error)
      }
    }
    return this.closed
  }
}
