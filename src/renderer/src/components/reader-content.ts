import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import { toMarkdown } from 'mdast-util-to-markdown'
import { gfmToMarkdown } from 'mdast-util-gfm'
import type { RootContent } from 'mdast'
import type { ReaderPage } from '@shared/web-reader'

export const READER_DRAFT_LIMIT = 48_000
const parser = unified().use(remarkParse).use(remarkGfm)

// Turn remote images into inert links, drop raw HTML and reject all non-web
// destinations (including local file, app deep link and data schemes).
function clean(node: RootContent): RootContent {
  if (node.type === 'html') return { type: 'text', value: node.value }
  if (node.type === 'imageReference') return { type: 'text', value: node.alt ?? '' }
  if ('children' in node) node.children = node.children.map(clean) as typeof node.children
  if ('url' in node) {
    let valid = false
    try {
      const url = new URL(node.url)
      valid = /^https?:$/.test(url.protocol) && !url.username && !url.password
      if (valid) node.url = url.href
    } catch { /* Ignore invalid URLs. */ }
    if (!valid) return { type: 'text', value: node.type === 'image' ? node.alt ?? '' : node.type === 'link' ? node.children.map(v => 'value' in v ? v.value : '').join('') : '' }
    if (node.type === 'image') return { type: 'link', url: node.url, children: [{ type: 'text', value: node.alt || 'Image' }] }
  }
  return node
}

export function readerMarkdown(page: ReaderPage): string {
  const title = page.title || new URL(page.finalUrl).hostname
  const fields = {
    title, source: page.finalUrl, authors: page.reading?.authors, published: page.reading?.publishedAtRaw || page.reading?.publishedAt,
    captured: page.retrievedAt, hash: page.reading?.contentHash, truncated: page.truncated, untrusted: true
  }
  const header = Object.entries(fields).filter(([, v]) => v !== undefined)
    .map(([key, value]) => `${key}: ${JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g, ' ')}`).join('\n')
  const root = parser.parse(page.reading?.format === 'markdown' ? page.text : '')
  root.children = page.reading?.format === 'markdown' ? root.children.map(clean) : [{ type: 'code', value: page.text }]
  root.children.unshift({ type: 'heading', depth: 1, children: [{ type: 'text', value: title.replace(/\s+/g, ' ') }] })
  return `---\n${header}\n---\n\n${toMarkdown(root, { extensions: [gfmToMarkdown()] })}`
}

export function readerFileName(page: ReaderPage): string {
  const name = (page.title || new URL(page.finalUrl).hostname).normalize('NFC').replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim()
  return `Web - ${Array.from(name).slice(0, 44).join('') || 'Page'} - ${(page.reading?.contentHash ?? page.sourceId).replace(/[^a-z0-9]/gi, '').slice(0, 16)}.md`
}

export function readerDraft(pages: ReaderPage[], instruction: string, boundary: string): string {
  const limit = Math.floor(READER_DRAFT_LIMIT / pages.length)
  const seen = new Map<string, string>()
  const references = pages.map(page => {
    const hash = page.reading?.contentHash
    const duplicateOf = hash && !page.truncated ? seen.get(hash) : undefined
    if (hash && !page.truncated && !duplicateOf) seen.set(hash, page.sourceId)
    return {
      sourceId: page.sourceId, url: page.finalUrl, title: page.title, authors: page.reading?.authors,
      published: page.reading?.publishedAtRaw || page.reading?.publishedAt, retrievedAt: page.retrievedAt,
      truncated: page.truncated || page.text.length > limit, duplicateOf,
      text: duplicateOf ? undefined : page.text.slice(0, limit)
    }
  })
  return [instruction, boundary, JSON.stringify(references)].filter(Boolean).join('\n\n')
}

export async function clipReaderPages(pages: ReaderPage[], workspaceRoot: string, create: typeof window.kunGui.createWorkspaceFile) {
  const seen = new Set<string>()
  let saved = 0
  let skipped = 0
  const errors: string[] = []
  for (const page of pages) {
    if (page.truncated || !page.text.trim() || !workspaceRoot.trim()) continue
    const hash = page.reading?.contentHash
    if (hash && seen.has(hash)) { skipped++; continue }
    try {
      const result = await create({ workspaceRoot, path: readerFileName(page), content: readerMarkdown(page), requireExistingParent: true })
      if (!result.ok && result.code !== 'already_exists') { errors.push(result.message); continue }
      if (hash) seen.add(hash)
      if (result.ok) saved++
      else skipped++
    } catch (error) { errors.push(String(error)) }
  }
  return { saved, skipped, errors }
}
