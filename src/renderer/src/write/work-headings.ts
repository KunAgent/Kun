import type { Nodes } from 'mdast'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'

export const projectParser = unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter)
export function headingText(node: Nodes): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value
  return 'children' in node ? node.children.map(headingText).join('') : ''
}

export function workHeadingSlug(heading: string): string {
  const slug = heading.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').replaceAll(' ', '-')
  // Spaces, punctuation and emoji variation selectors alone aren't names.
  return /[\p{L}\p{N}]/u.test(slug) ? slug : ''
}

/** `undefined` is a heading, `null` is an invalid line reference. Lowercase
 * `l12` deliberately stays available for a heading whose text is "L12". */
export function workLineRange(fragment: string, lineCount = Number.MAX_SAFE_INTEGER):
  { line: number; lineEnd?: number } | null | undefined {
  const match = /^L(\d+)(?:-L(\d+))?$/.exec(fragment)
  if (!match) return undefined
  const line = Number(match[1])
  const end = Number(match[2] ?? match[1])
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(end) || line < 1 || end < line || end > lineCount) return null
  return match[2] ? { line, lineEnd: end } : { line }
}

/** The suffix itself can collide with a prior literal heading (e.g. Title-1). */
export function headingSlugs(): (text: string, line: number) => string {
  const used = new Map<string, number>()
  return (text, line) => {
    const base = workHeadingSlug(text)
    // Line references live outside the lowercase slug namespace. Never
    // turn a second unnamed heading into a synthetic suffix such as `-1`.
    if (!base) return `L${line}`
    let slug = base
    let suffix = used.get(base) ?? 0
    while (used.has(slug)) slug = `${base}-${++suffix}`
    used.set(base, suffix)
    if (slug !== base) used.set(slug, 0)
    return slug
  }
}

export function headingLine(content: string, target: string): number | undefined {
  const next = headingSlugs()
  function scan(node: Nodes): number | undefined {
    if (node.type === 'heading' && node.position && next(headingText(node), node.position.start.line) === target) {
      return node.position.start.line
    }
    if ('children' in node) for (const child of node.children) {
      const line = scan(child)
      if (line) return line
    }
  }
  return scan(projectParser.parse(content))
}
