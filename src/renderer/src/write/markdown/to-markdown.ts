/**
 * mdast → Markdown serialization.
 *
 * Wraps `mdast-util-to-markdown` with the GFM/math/frontmatter extensions and
 * handlers for the Work custom nodes (`workRaw`, `wikiLink`). `callout`
 * nodes are expanded back to `> [!type]` blockquotes before serialization so
 * the standard blockquote writer applies.
 */
import { toMarkdown, type Options as ToMarkdownOptions, type Handle } from 'mdast-util-to-markdown'
import { gfmToMarkdown } from 'mdast-util-gfm'
import { mathToMarkdown } from 'mdast-util-math'
import { frontmatterToMarkdown } from 'mdast-util-frontmatter'
import type { Node } from 'unist'

type LooseNode = Node & {
  type: string
  value?: string
  raw?: string
  children?: LooseNode[]
  calloutType?: string
  calloutTypeRaw?: string
  title?: string
}

const workHandlers: Record<string, Handle> = {
  workCalloutMarker(node) {
    return String((node as LooseNode).value)
  },
  workRaw(node) {
    return String((node as LooseNode).raw ?? '')
  },
  wikiLink(node) {
    return String((node as LooseNode).raw ?? '')
  }
}

/** Rebuild a `callout` node as a `> [!type] title` blockquote. */
function calloutToBlockquote(node: LooseNode): LooseNode {
  const raw = node.calloutTypeRaw ?? node.calloutType ?? 'note'
  const type = node.calloutType ?? raw
  const spelling = raw.toLowerCase() === type.toLowerCase() ? raw
    : raw === raw.toUpperCase() ? type.toUpperCase() : type
  const title = node.title?.replace(/[\r\n]+/g, ' ').trim()
  // This is Markdown syntax, not text. Only real callouts bypass bracket
  // escaping; an ordinary quote containing a literal marker stays escaped.
  const marker: LooseNode = {
    type: 'workCalloutMarker',
    value: `[!${spelling}]${title ? ` ${title}` : ''}`
  }
  return {
    type: 'blockquote',
    children: [marker, ...(node.children ?? [])]
  }
}

function expand(node: LooseNode): LooseNode {
  const expandedChildren = node.children?.map((child) => expand(child))
  const current: LooseNode = expandedChildren ? { ...node, children: expandedChildren } : node
  return current.type === 'callout' ? calloutToBlockquote(current) : current
}

/**
 * Expand callouts into blockquotes for the Work Markdown handlers.
 */
export function expandWorkNodes<T extends Node>(node: T): T {
  return expand(node as LooseNode) as unknown as T
}

export type WorkMarkdownSerializeOptions = {
  /** Bullet marker for lists: `-`, `*`, or `+`. Default `-`. */
  bullet?: '-' | '*' | '+'
  /** Fence marker for code blocks. Default backtick. */
  fence?: '`' | '~'
  /** Extra mdast-util-to-markdown option overrides. */
  overrides?: Partial<ToMarkdownOptions>
}

const baseOptions = (opts: WorkMarkdownSerializeOptions): ToMarkdownOptions => ({
  bullet: opts.bullet ?? '-',
  fence: opts.fence ?? '`',
  fences: true,
  listItemIndent: 'one',
  handlers: workHandlers,
  // Keep the first body paragraph on the very next quoted line. Other
  // blocks (e.g. thematic breaks) need the normal block boundary.
  join: [(left, right) => {
    if ((left.type as string) === 'workCalloutMarker' && right.type === 'paragraph') return 0
    return undefined
  }],
  extensions: [
    gfmToMarkdown(),
    mathToMarkdown(),
    frontmatterToMarkdown(['yaml'])
  ],
  ...opts.overrides
})

/** Serialize a fragment (one or more mdast blocks) to Markdown. */
export function mdastBlocksToMarkdown(
  nodes: Node[],
  options: WorkMarkdownSerializeOptions = {}
): string {
  const expanded = nodes.map((node) => expandWorkNodes(node))
  return toMarkdown(
    { type: 'root', children: expanded } as unknown as Parameters<typeof toMarkdown>[0],
    baseOptions(options)
  )
}
