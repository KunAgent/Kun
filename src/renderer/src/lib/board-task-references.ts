export const BOARD_TASK_REFERENCE_SCHEME = 'kun-board-task:'

type HastNode = {
  type?: string
  value?: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

const BLOCKED_PARENTS = new Set([
  'a',
  'button',
  'code',
  'pre',
  'script',
  'style',
  'textarea',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6'
])

const TASK_SEQ_REGEX = /(?<![\p{L}\p{N}_/#&=-])#([1-9]\d{0,4})(?![\p{L}\p{N}_-])/gu

export function parseBoardTaskReferenceHref(href: string | undefined): number | null {
  if (!href || !href.startsWith(BOARD_TASK_REFERENCE_SCHEME)) return null
  const raw = href.slice(BOARD_TASK_REFERENCE_SCHEME.length).trim()
  if (!/^[1-9]\d{0,4}$/.test(raw)) return null
  const parsed = Number.parseInt(raw, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function splitTextNode(text: string): HastNode[] | null {
  TASK_SEQ_REGEX.lastIndex = 0
  let match: RegExpExecArray | null
  let cursor = 0
  const out: HastNode[] = []

  while ((match = TASK_SEQ_REGEX.exec(text)) !== null) {
    const full = match[0]
    const digits = match[1]
    if (!full || !digits) continue
    if (match.index > cursor) {
      out.push({ type: 'text', value: text.slice(cursor, match.index) })
    }
    out.push({
      type: 'element',
      tagName: 'a',
      properties: {
        href: `${BOARD_TASK_REFERENCE_SCHEME}${digits}`,
        className: ['ds-board-task-link']
      },
      children: [{ type: 'text', value: full }]
    })
    cursor = match.index + full.length
  }

  if (out.length === 0) return null
  if (cursor < text.length) {
    out.push({ type: 'text', value: text.slice(cursor) })
  }
  return out
}

function transformNode(node: HastNode): void {
  if (!Array.isArray(node.children)) return
  if (typeof node.tagName === 'string' && BLOCKED_PARENTS.has(node.tagName.toLowerCase())) {
    return
  }
  const nextChildren: HastNode[] = []
  let changed = false
  for (const child of node.children) {
    if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('#')) {
      const replaced = splitTextNode(child.value)
      if (replaced) {
        nextChildren.push(...replaced)
        changed = true
        continue
      }
    }
    transformNode(child)
    nextChildren.push(child)
  }
  if (changed) {
    node.children = nextChildren
  }
}

export function rehypeBoardTaskReferences(): (tree: HastNode) => void {
  return transformNode
}
