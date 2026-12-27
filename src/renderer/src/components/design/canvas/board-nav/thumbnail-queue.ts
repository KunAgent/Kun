// Keep the queue independent of the canvas's live previews. Each visible
// thumbnail owns a cancellable ticket; duplicates never capture in parallel.
export class ThumbnailQueue {
  private waiting = new Map<() => void, string>()
  private running = new Set<string>()

  constructor(private readonly limit: number) {}

  add(key: string, start: () => void): () => void {
    this.waiting.set(start, key)
    this.pump()
    return () => {
      if (this.waiting.delete(start)) return
      this.running.delete(key)
      this.pump()
    }
  }

  private pump(): void {
    for (const [start, key] of this.waiting) {
      if (this.running.size >= this.limit) break
      if (this.running.has(key)) continue
      this.waiting.delete(start)
      this.running.add(key)
      start()
    }
  }
}

export const thumbnailQueue = new ThumbnailQueue(2)
