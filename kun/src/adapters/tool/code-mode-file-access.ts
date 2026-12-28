import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { TextDecoder } from 'node:util'
import ignore from 'ignore'
import { z } from 'zod'
import type { ToolHostContext } from '../../ports/tool-host.js'
import type { Method } from '../../codemode/runtime.js'
import { redactSecretText } from '../../config/secret-redaction.js'
import { isFastContextExcludedRelativePath, resolveWorkspacePath } from './builtin-tool-utils.js'

const path = z.string().min(1).max(512)
const pattern = z.string().min(1).max(256)
const list = { path: path.default('.'), limit: z.number().int().min(1).max(100).default(50) }
export const inputs = {
  read: z.strictObject({ path }), ls: z.strictObject(list),
  glob: z.strictObject({ ...list, pattern }),
  grep: z.strictObject({ ...list, pattern, glob: pattern.optional(), ignoreCase: z.boolean().optional() })
}
function check(ok: unknown): asserts ok { if (!ok) throw Error('NOT_ALLOWED') }
function safe(name: string) {
  return name.length > 0 && !name.startsWith('.') && !/[. ]$|[\\/:]|\p{Cc}/u.test(name) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)|credential|secret|password|private[_-]?key|^id_(rsa|ed25519|ecdsa)|\.(pem|key|pfx|p12|crt|cer|env|kdbx)$/i.test(name) &&
    !isFastContextExcludedRelativePath(name)
}
// Bounded wildcard matcher, no user-controlled regular expressions.
function match(pattern: string, pathText: string) {
  // The /u pattern tokenizer and path cursor must both count Unicode code points.
  const value = Array.from(pathText)
  const tokens = pattern.match(/\*\*\/|\*\*|./gu) ?? []
  let previous = new Set([0])
  for (const token of tokens) {
    const next = new Set<number>()
    for (let i = 0; i <= value.length; i++) {
      if (token.startsWith('*')) {
        if (previous.has(i) || (next.has(i - 1) && (token !== '*' || value[i - 1] !== '/'))) next.add(i)
      } else if (previous.has(i - 1) && (token === '?' ? value[i - 1] !== '/' : token === value[i - 1])) next.add(i)
    }
    if (token === '**/') for (const i of next) if (!previous.has(i) && value[i - 1] !== '/') next.delete(i)
    previous = next
  }
  return previous.has(value.length)
}
export class CodeModeFiles {
  private bytes = 8 * 1024 ** 2
  private entries = 4096
  private ignores = new Map<string, ReturnType<typeof ignore>>()
  private async text(file: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const before = await lstat(file)
    check(before.isFile() && before.nlink === 1 && before.ino && before.size <= Math.min(262144, this.bytes))
    const f = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = await f.stat()
      check(stat.dev === before.dev && stat.ino === before.ino && stat.size === before.size && await realpath(file) === file)
      this.bytes -= stat.size
      const buf = Buffer.alloc(stat.size + 1)
      let offset = 0
      while (offset < buf.length) {
        signal.throwIfAborted()
        const { bytesRead } = await f.read(buf, offset, buf.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      const after = await f.stat()
      check(offset === stat.size && after.nlink === 1 && stat.ctimeMs === after.ctimeMs && await realpath(file) === file)
      const content = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, offset))
      check(!content.includes('\0'))
      return { content, revision: `${stat.size}:${stat.mtimeMs}` }
    } finally { await f.close() }
  }
  private async allowed(root: string, rel: string, directory: boolean, signal: AbortSignal) {
    const parts = rel.split('/')
    for (let i = 0; i < parts.length; i++) {
      const base = join(root, ...parts.slice(0, i))
      let rules = this.ignores.get(base)
      if (!rules) {
        rules = ignore()
        for (const name of ['.gitignore', '.ignore', '.rgignore']) {
          try { rules.add((await this.text(join(base, name), signal)).content) }
          catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
        }
        this.ignores.set(base, rules)
      }
      if (rules.ignores(parts.slice(i).join('/') + (directory ? '/' : ''))) return false
    }
    return true
  }
  async execute(method: Method, args: Record<string, unknown>, context: ToolHostContext) {
    const a = { path: inputs[method].parse(args).path }
    const signal = context.abortSignal
    const root = resolve(context.workspace)
    check(await realpath(root) === root && root !== resolve(root, '..'))
    const parts = a.path === '.' ? [] : a.path.split('/')
    check(parts.length <= 12 && parts.every(safe))
    const { absolutePath } = await resolveWorkspacePath(a.path, context, { enforceWorkspaceBoundary: true })
    check(absolutePath === join(root, ...parts) && await realpath(absolutePath) === absolutePath)
    if (parts.length) check(await this.allowed(root, a.path, (await lstat(absolutePath)).isDirectory(), signal))
    const read = async (file: string) => {
      const data = await this.text(file, signal)
      check(redactSecretText(data.content) === data.content && !data.content.includes('PRIVATE KEY-----'))
      return data
    }
    if (method === 'read') return { ...await read(absolutePath), relative_path: a.path, truncated: false }
    const query = inputs[method].parse(args)
    const matches: Record<string, unknown>[] = []
    const search = method === 'grep' ? inputs.grep.parse(args) : undefined
    const glob = method === 'glob' ? inputs.glob.parse(args).pattern : search?.glob
    const fold = (text: string) => search?.ignoreCase ? text.toLowerCase() : text
    const needle = fold(search?.pattern ?? '')
    let truncated = false
    const visit = async (sub: string[]) => {
      const dir = join(absolutePath, ...sub)
      check(await realpath(dir) === dir)
      for await (const entry of await opendir(dir)) {
        signal.throwIfAborted()
        check(--this.entries >= 0)
        if (matches.length >= query.limit) { truncated = true; return }
        if (!safe(entry.name) || (!entry.isFile() && !entry.isDirectory())) continue
        const tail = [...sub, entry.name]
        const rel = [...parts, ...tail].join('/')
        if (rel.length > 512 || parts.length + tail.length > 12) { truncated = true; continue }
        if (!await this.allowed(root, rel, entry.isDirectory(), signal)) continue
        const ref = { relative_path: rel }
        if (method === 'ls') matches.push({ ...ref, name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' })
        else if (entry.isDirectory()) await visit(tail)
        else if (!glob || match(glob, tail.join('/'))) {
          if (method === 'glob') matches.push(ref)
          else {
            const lines = (await read(join(root, rel))).content.split(/\r?\n/)
            for (const [index, text] of lines.entries()) {
              if (!fold(text).includes(needle)) continue
              if (matches.length >= query.limit) { truncated = true; return }
              matches.push({ ...ref, line: index + 1, text })
            }
          }
        }
      }
    }
    if (method === 'grep' && (await lstat(absolutePath)).isFile()) {
      for (const [index, text] of (await read(absolutePath)).content.split(/\r?\n/).entries()) {
        if (!fold(text).includes(needle)) continue
        if (matches.length >= query.limit) { truncated = true; break }
        matches.push({ relative_path: a.path, line: index + 1, text })
      }
    } else await visit([])
    return method === 'ls' ? { entries: matches, truncated } : { matches, truncated }
  }
}
