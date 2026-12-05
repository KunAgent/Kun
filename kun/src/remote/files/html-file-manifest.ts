import { createHash } from 'node:crypto'
import { basename, resolve } from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { canonical, HTML_FILE_MAX_BYTES, HTML_FILE_MAX_RESOURCES, HTML_FILE_RESOURCE_MAX_BYTES, HTML_FILE_TOTAL_MAX_BYTES,
  htmlFileMediaType, htmlFileResourcePath, replaceHtmlFileCssReferences, validHtmlFilePath, validateHtmlFileManifest,
  type HtmlFileManifest, type HtmlFileMember } from '@kun/remote-protocol'
import { checkedProjectRead, fileRevision } from './project-content.js'
import { permittedProjectFile } from './project-file-permissions.js'
import type { ServerRuntime } from '../../server/routes/server-runtime.js'

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const skipped = new Set(['script', 'base', 'iframe', 'frame', 'object', 'embed', 'template', 'noscript'])

function references(html: string, onReference: (reference: string) => void) {
  const css = (text: string) => replaceHtmlFileCssReferences(text, ref => { onReference(ref); return undefined })
  const stack: DefaultTreeAdapterMap['node'][] = [parse(html)]
  let visited = 0
  while (stack.length) {
    if (++visited > 20000) throw Error('HTML_FILE_LIMIT')
    const node = stack.pop()!
    if ('tagName' in node) {
      const tag = node.tagName
      if (skipped.has(tag) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue
      const attr = (name: string) => node.attrs.find(value => value.name === name)?.value
      if (tag === 'link' && attr('rel')?.toLowerCase() === 'stylesheet') onReference(attr('href') ?? '')
      if (tag === 'img') onReference(attr('src') ?? '')
      if (tag === 'style') for (const child of node.childNodes) if ('value' in child) css(child.value)
      const style = attr('style')
      if (style) css(style)
    }
    if ('childNodes' in node) stack.push(...node.childNodes)
  }
}

/** The same canonical path and inode checks protect both browsing and sync. */
export async function htmlFileManifest(runtime: ServerRuntime, projectId: string, root: string, relativePath: string): Promise<HtmlFileManifest> {
  if (!validHtmlFilePath(relativePath) || !/\.html?$/i.test(relativePath)) throw Error('FILE_NOT_ALLOWED')
  const permitted = (path: string) => permittedProjectFile(runtime, root, path)
  async function read(path: string, mimeType: string, max: number) {
    const absolute = resolve(root, path)
    if (!await permitted(absolute)) throw Error('FILE_NOT_ALLOWED')
    const info = await stat(await realpath(absolute))
    if (!info.isFile() || info.size < 1 || info.size > max) throw Error('HTML_FILE_LIMIT')
    const revision = fileRevision(info)
    const content = await checkedProjectRead(root, absolute, revision, 0, max, permitted)
    if (content.data.length !== info.size) throw Error('FILE_CHANGED')
    return { member: { path, mimeType, size: content.data.length, revision, sha256: digest(content.data) }, data: content.data }
  }
  const source = await read(relativePath, 'text/html', HTML_FILE_MAX_BYTES)
  const decode = (data: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(data)
  const seen = new Set([relativePath]), missing = new Set<string>(), queue: string[] = [], resources: HtmlFileMember[] = []
  let bytes = source.member.size
  function add(from: string, ref: string) {
    const path = htmlFileResourcePath(from, ref)
    if (!path || seen.has(path)) return
    if (!htmlFileMediaType(path) || queue.length + resources.length >= HTML_FILE_MAX_RESOURCES) {
      if (missing.size < HTML_FILE_MAX_RESOURCES) missing.add(path)
      return
    }
    seen.add(path); queue.push(path)
  }
  references(decode(source.data), ref => add(relativePath, ref))
  while (queue.length) {
    const path = queue.shift()!, mimeType = htmlFileMediaType(path)!
    try {
      const remaining = Math.min(HTML_FILE_RESOURCE_MAX_BYTES, HTML_FILE_TOTAL_MAX_BYTES - bytes)
      const resource = await read(path, mimeType, remaining)
      const css = mimeType === 'text/css' ? decode(resource.data) : undefined
      bytes += resource.member.size; resources.push(resource.member)
      if (css !== undefined) replaceHtmlFileCssReferences(css, ref => { add(path, ref); return undefined })
    } catch { if (missing.size < HTML_FILE_MAX_RESOURCES) missing.add(path) }
  }
  resources.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  const data = { projectId, name: basename(relativePath), entry: source.member, resources, missing: [...missing].sort() }
  return validateHtmlFileManifest({ ...data, version: digest(canonical(data)) })
}
