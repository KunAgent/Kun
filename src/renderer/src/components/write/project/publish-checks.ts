import type { Nodes } from 'mdast'
import { REDACTED_SECRET, redactSecretText } from '@shared/secret-redaction'
import { parseDocument } from 'yaml'
import { projectParser as parser, headingText, headingSlugs, workHeadingSlug, workLineRange } from '../../../write/work-headings'
import { publishIndex, type PublishDocument, type PublishInput } from './publish-target'

export const publishErrors = ['parse', 'frontmatter', 'sensitive', 'conflict', 'local', 'asset', 'link', 'anchor', 'ignored'] as const
export const publishWarnings = ['unsaved', 'untracked', 'wiki', 'unsupported', 'draft', 'todo'] as const
export type PublishCode = (typeof publishErrors)[number] | (typeof publishWarnings)[number]
export type PublishIssue = { code: PublishCode; document: PublishDocument; line: number; detail: string }

const secretMarker = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:gh[pousr]_[a-zA-Z0-9]{36}|github_pat_[a-zA-Z0-9_]{50,}|sk-(?:proj-)?[a-zA-Z0-9_-]{32,})\b/

function matchesSecret(text: string): boolean {
  return secretMarker.test(text) || redactSecretText(text) !== text
}

/** Shared by diagnostics, preflight and AI excerpts, before any truncation.
 * Decode runs separately so a literal '%' elsewhere cannot mask a URL. */
export function sensitivePublishText(value: string): boolean {
  if (matchesSecret(value)) return true
  if (!value.includes('%')) return false
  const decoded = value.replace(/(?:%[\da-f]{2})+/gi, (run) => {
    try { return decodeURIComponent(run) } catch { return run }
  })
  return decoded !== value && matchesSecret(decoded)
}

export function publishDetail(value: string): string {
  return sensitivePublishText(value) ? REDACTED_SECRET : value.slice(0, 240)
}

type Reference = { line: number; url: string; image: boolean }
function inspect(document: PublishDocument) {
  const tree = parser.parse(document.content)
  const lines = document.content.split(/\r\n?|\n/)
  const anchors = new Map<string, number>()
  const next = headingSlugs()
  const headings: { text: string; line: number; level: number; slug: string }[] = []
  const definitions = new Map<string, string>()
  const references: Reference[] = []
  const codeLines = new Set<number>()
  const issues: PublishIssue[] = []
  const seen = new Set<string>()
  function add(code: PublishCode, line: number, detail = lines[line - 1]?.trim() || ''): void {
    const key = `${code}:${line}`
    if (seen.has(key)) return
    seen.add(key)
    issues.push({ code, document, line, detail: publishDetail(detail) })
  }

  function scanText(value: string, firstLine: number): void {
    value.split(/\r\n?|\n/).forEach((text, i) => {
      const line = firstLine + i
      if (/\b(?:TODO|FIXME|TBD|XXX)\b|待办|待补充|待完善/i.test(text)) add('todo', line)
      if (/\bdraft\b|草稿|未发布/i.test(text) && !/\bdraft\s*:\s*false\b/i.test(text)) add('draft', line)
      if (/(?:^|[^\\])!?\[\[[^\]]+\]\]/.test(text)) add('wiki', line)
      if (/==[^=]+==|%%.*%%|\{\{[^}]+\}\}/.test(text)) add('unsupported', line)
      if (/(?:^|[\s("'：])(?:file:\/|[a-z]:[\\/]|~\/|\/(?:Users|home|private|Volumes|tmp|root)\/|\\\\[^\\]+\\)/i.test(text)) add('local', line)
      // Undefined full references are plain text to CommonMark.
      for (const match of text.matchAll(/(?<!\\)(!?)\[[^[\]]+\]\[[^[\]]*\]/g)) {
        add(match[1] ? 'asset' : 'link', line, match[0])
      }
    })
  }

  function visit(node: Nodes, inLink = false): void {
    const line = node.position?.start.line ?? 1
    switch (node.type) {
      case 'code':
      case 'inlineCode':
        // A closing conflict marker is parsed as nested blockquotes. Inspect
        // the original lines later, with code regions removed from that pass.
        for (let n = line; n <= (node.position?.end.line ?? line); n++) codeLines.add(n)
        return
      case 'heading': {
        const text = headingText(node)
        const slug = next(text, line)
        headings.push({ text, line, level: node.depth, slug })
        anchors.set(slug, line)
        break
      }
      case 'definition':
        return
      case 'imageReference':
      case 'linkReference':
        references.push({ line, image: node.type === 'imageReference', url: definitions.get(node.identifier) ?? '' })
        break
      case 'link':
      case 'image':
        references.push({ line, image: node.type === 'image', url: node.url })
        break
      case 'yaml': {
        // Validate syntax only. Do not expand aliases or expose YAML values
        // (which can include private metadata) in the issue list.
        const yaml = parseDocument(node.value, { schema: 'failsafe', prettyErrors: false })
        const error = yaml.errors[0]
        if (error) add('frontmatter', line + node.value.slice(0, error.pos[0]).split(/\r\n?|\n/).length, document.relative)
        node.value.split(/\r\n?|\n/).forEach((text, i) => {
          if (/^\s*(?:draft\s*:\s*["']?(?:true|yes|1)|published\s*:\s*["']?(?:false|no|0)|status\s*:\s*["']?draft)\b/i.test(text)) add('draft', line + i + 1)
        })
        return
      }
      case 'listItem':
        if (node.checked === false) add('todo', line)
        break
      case 'text':
        // Link labels and autolinks are not editorial markers.
        if (!inLink) scanText(document.content.slice(node.position?.start.offset, node.position?.end.offset), line)
        return
      case 'html': {
        if (node.value.startsWith('<!--')) {
          scanText(node.value, line)
          return
        }
        if (!node.value.startsWith('</')) add('unsupported', line)
        // Inspect common HTML resources as text only, never as DOM elements.
        for (const match of node.value.matchAll(/\s(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
          references.push({ line, image: match[1].toLowerCase() === 'src', url: match[2] ?? match[3] ?? match[4] })
        }
        for (const match of node.value.matchAll(/<a\s+(?:name|id)=["']([^"']+)["']/gi)) anchors.set(match[1], line)
        return
      }
    }
    if ('children' in node) {
      const linked = inLink || node.type === 'link' || node.type === 'linkReference'
      for (const child of node.children) visit(child, linked)
    }
  }
  // Collect definitions first, including those nested in lists or quotes.
  function collect(node: Nodes): void {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url)
    else if ('children' in node) node.children.forEach(collect)
  }
  collect(tree)
  visit(tree)
  if (sensitivePublishText(document.relative)) add('sensitive', 1, REDACTED_SECRET)
  // The parser may normalize an escaped or entity-encoded destination.
  for (const ref of references) {
    if (sensitivePublishText(ref.url)) add('sensitive', ref.line, REDACTED_SECRET)
  }
  let inConflict = false
  lines.forEach((text, i) => {
    // A private key accidentally pasted in an example is still publishable.
    // Never copy the matched value to the diagnostic, including for code.
    if (sensitivePublishText(text)) add('sensitive', i + 1, REDACTED_SECRET)
    if (codeLines.has(i + 1)) return
    if (/^\s*<{7,}(?:\s|$)/.test(text)) inConflict = true
    // Outside a conflict, ======= is also a valid setext underline.
    if (/^\s*(?:<{7,}|>{7,}|\|{7,})(?:\s|$)/.test(text) || (inConflict && /^\s*={7,}\s*$/.test(text))) {
      add('conflict', i + 1)
    }
    if (/^\s*>{7,}(?:\s|$)/.test(text)) inConflict = false
  })
  return { anchors, headings, issues, references, codeLines, lineCount: lines.length }
}

export type ProjectScans = Map<string, ReturnType<typeof inspect>>

// Maps and sets cross the worker boundary. Keep the resolver closures local.
export function scanDocuments(documents: readonly PublishDocument[]): ProjectScans {
  const scans: ProjectScans = new Map()
  for (const doc of documents) {
    try { scans.set(doc.relative, inspect(doc)) } catch { /* Report missing scans below. */ }
  }
  return scans
}

export function publishPreflight(input: PublishInput, prepared?: ProjectScans) {
  const index = publishIndex(input)
  const issues: PublishIssue[] = []
  const checked = [...index.docs.values()].filter((doc) => !index.isIgnored(doc.relative))
  const scans = prepared ?? scanDocuments(checked)
  for (const doc of checked) {
    if (doc.dirty) issues.push({ code: 'unsaved', document: doc, line: 1, detail: doc.relative })
    if (!scans.has(doc.relative)) issues.push({ code: 'parse', document: doc, line: 1, detail: doc.relative })
  }

  function anchorLine(relative: string, fragment: string): number | undefined {
    const scan = scans.get(relative)
    if (!scan || !fragment) return
    const range = workLineRange(fragment, scan.lineCount)
    if (range !== undefined) return range?.line
    return scan.anchors.get(fragment) ?? scan.anchors.get(workHeadingSlug(fragment))
  }

  for (const document of checked) {
    const scan = scans.get(document.relative)
    if (!scan) continue
    for (const issue of scan.issues) issues.push(issue)
    for (const { line, url, image } of scan.references) {
      const target = index.resolve(url, document.relative, image)
      if (target.kind === 'external') continue
      let code: PublishCode
      if (target.kind === 'file') {
        if (target.relative !== document.relative && input.untracked?.has(target.relative)) {
          issues.push({ code: 'untracked', document, line, detail: target.relative })
        }
        if (image || !target.fragment || !scans.has(target.relative) || anchorLine(target.relative, target.fragment)) continue
        code = 'anchor'
      } else if (target.kind === 'missing') {
        code = image ? 'asset' : 'link'
      } else code = target.kind
      issues.push({ code, document, line, detail: url || (image ? '![]()' : '[]()') })
    }
  }
  // Another warning on a sensitive line must not disclose the same secret.
  const redacted = new Set(issues.filter((issue) => issue.code === 'sensitive').map((i) => `${i.document.relative}:${i.line}`))
  for (const issue of issues) {
    const sameLine = redacted.has(`${issue.document.relative}:${issue.line}`)
    issue.detail = sameLine ? REDACTED_SECRET : publishDetail(issue.detail)
  }
  return { issues, checked, index, anchorLine, scans }
}
