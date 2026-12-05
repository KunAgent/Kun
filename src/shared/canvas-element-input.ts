export const CANVAS_LABEL_TYPES: ReadonlySet<string> = new Set(['rectangle', 'ellipse', 'diamond', 'arrow'])

export function canvasRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

export function isCanvasNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isCanvasLinearPoints(value: unknown): value is [number, number][] {
  return Array.isArray(value) && value.length >= 2 && value.every((point) =>
    Array.isArray(point) && point.length === 2 && isCanvasNumber(point[0]) && isCanvasNumber(point[1]))
}

export function canvasFrameName(element: Record<string, unknown>): string | undefined {
  if (typeof element.name === 'string') return element.name
  const legacyLabel = canvasRecord(element.label)?.text
  return typeof legacyLabel === 'string' ? legacyLabel : undefined
}

export function canvasBindingId(value: unknown): string | undefined {
  const binding = canvasRecord(value)
  const id = binding?.elementId ?? binding?.id
  return typeof id === 'string' ? id : undefined
}
