export const MAX_BYTES = 64 * 1024 * 1024
export const MAX_VERTICES = 3_000_000
export const MAX_FACES = 1_000_000
export const MAX_NODES = 10_000

export class ModelError extends Error {
  constructor(readonly code: 'external' | 'invalid' | 'complex') {
    super(`Cannot load model: ${code}`)
  }
}

export function check(condition: unknown): asserts condition {
  if (!condition) throw new ModelError('invalid')
}

export function limit(value: number, max: number): void {
  if (value > max) throw new ModelError('complex')
}

export function decode(bytes: ArrayBuffer | Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}
