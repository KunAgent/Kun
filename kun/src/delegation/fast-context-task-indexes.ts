/**
 * Source calls are persisted before the host executes them. Apply exactly the
 * same repair on execution and replay, without mutating the recorded arguments.
 * Never infer a group, shift zero-based indexes or drop an invalid member.
 */
export function normalizeFastContextTaskIndexes(value: unknown, taskCount: number): number[] | undefined {
  if (typeof value === 'string') {
    if (value.length > 128) return undefined
    value = value.trim()
    if (typeof value === 'string' && value.startsWith('[')) {
      try {
        value = JSON.parse(value)
      } catch {
        return undefined
      }
    }
  }
  const entries = Array.isArray(value) ? value : value == null || value === '' ? [] : [value]
  if (entries.length === 0) return taskCount === 1 ? [1] : undefined
  // Allow duplicate owners, but never walk an unbounded model-supplied array.
  if (entries.length > 8) return undefined
  const indexes = new Set<number>()
  for (const entry of entries) {
    const index = typeof entry === 'string' && entry.length <= 16 && /^\d+$/.test(entry.trim())
      ? Number(entry) : entry
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 1 || index > taskCount) return undefined
    indexes.add(index)
  }
  return [...indexes].sort((a, b) => a - b)
}
