import { resolve } from 'node:path'
import type { JsonValue } from '../extensions/types.js'
import type { ExtensionPrincipal } from './extension-agent-service.js'

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly values: Array<{
    value: T
    bytes: number
    accepted?: (accepted: boolean) => void
  }> = []
  private readonly waiters: Array<{ resolve(value: IteratorResult<T>): void; reject(error: unknown): void }> = []
  private bufferedBytes = 0
  private terminal = false
  private error: unknown

  constructor(private readonly options: {
    maximumItems: number
    maximumBytes: number
    sizeOf(value: T): number
  }) {}

  pushLegacy(value: T): boolean {
    return this.enqueue(value)
  }

  pushBackpressured(value: T): Promise<boolean> {
    if (this.terminal) return Promise.resolve(false)
    const waiter = this.waiters.shift()
    if (waiter) {
      waiter.resolve({ value, done: false })
      return Promise.resolve(true)
    }
    const bytes = this.options.sizeOf(value)
    if (!this.hasCapacity(bytes)) return Promise.resolve(false)
    return new Promise((resolve) => {
      this.values.push({ value, bytes, accepted: resolve })
      this.bufferedBytes += bytes
    })
  }

  end(): void {
    if (this.terminal) return
    this.terminal = true
    for (const waiter of this.waiters.splice(0)) waiter.resolve({ value: undefined, done: true })
  }

  fail(error: unknown): void {
    if (this.terminal) return
    this.terminal = true
    this.error = error
    for (const entry of this.values.splice(0)) entry.accepted?.(false)
    this.bufferedBytes = 0
    for (const waiter of this.waiters.splice(0)) waiter.reject(error)
  }

  close(): void {
    if (this.terminal && this.values.length === 0) return
    this.terminal = true
    for (const entry of this.values.splice(0)) entry.accepted?.(false)
    this.bufferedBytes = 0
    for (const waiter of this.waiters.splice(0)) waiter.resolve({ value: undefined, done: true })
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const entry = this.values.shift()
        if (entry !== undefined) {
          this.bufferedBytes -= entry.bytes
          entry.accepted?.(true)
          return Promise.resolve({ value: entry.value, done: false })
        }
        if (this.error !== undefined) return Promise.reject(this.error)
        if (this.terminal) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }))
      },
      return: async () => {
        this.close()
        return { value: undefined, done: true }
      }
    }
  }

  private enqueue(value: T): boolean {
    if (this.terminal) return false
    const waiter = this.waiters.shift()
    if (waiter) {
      waiter.resolve({ value, done: false })
      return true
    }
    const bytes = this.options.sizeOf(value)
    if (!this.hasCapacity(bytes)) return false
    this.values.push({ value, bytes })
    this.bufferedBytes += bytes
    return true
  }

  private hasCapacity(bytes: number): boolean {
    return this.values.length < this.options.maximumItems &&
      this.bufferedBytes + bytes <= this.options.maximumBytes
  }
}
