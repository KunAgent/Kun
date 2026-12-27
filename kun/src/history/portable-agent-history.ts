import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'

// Only explicitly selected local sources. Never follow a history entry into a project or load tool results.
export const portableRoots = {
  pi: '.pi/agent/sessions', omp: '.omp/agent/sessions',
  'gemini-cli': '.gemini/tmp', 'qwen-code': '.qwen/projects',
  'cursor-cli': '.cursor/projects', copilot: '.copilot/session-state'
} as const
export type PortableProvider = keyof typeof portableRoots
export type PortableSession = {
  harnessId: PortableProvider; sessionId: string; title: string; workspace: string; updatedAt: string
  model?: string; branch?: string; excerpt: string; canResume: boolean
}

type Row = Record<string, unknown>
const obj = (v: unknown): Row => v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {}
function text(v: unknown): string {
  if (typeof v === 'string') return v.slice(0, 8000)
  if (!Array.isArray(v)) return ''
  return v.slice(0, 40).map(obj).filter(x => !x.thought && !x.functionCall && !x.functionResponse &&
    (x.type === 'text' || x.type === 'input_text' || x.type === 'output_text' || !x.type))
    .map(x => typeof x.text === 'string' ? x.text.slice(0, 4000) : '').join('').slice(0, 8000)
}
const simple = (v: unknown) => typeof v === 'string' ? v.trim().slice(0, 512) : ''

export function projectPortable(provider: PortableProvider, body: string, fallback: string, updatedAt: string): PortableSession | null {
  let rows: unknown[]
  try { const doc = JSON.parse(body); rows = Array.isArray(doc) ? doc : [doc] }
  catch {
    rows = []
    for (const line of body.split('\n', 50_000)) {
      if (!line.trim()) continue
      try { rows.push(JSON.parse(line)) } catch { /* ignore incomplete append */ }
    }
  }
  const root = obj(rows[0])
  if (Array.isArray(root.messages)) rows = [root, ...root.messages]
  let id = simple(root.sessionId) || (root.type === 'session' ? simple(root.id) : '')
  let workspace = simple(root.cwd), model = '', branch = '', title = ''
  const parts: string[] = []
  let chars = 0
  for (const item of rows) {
    const r = obj(item), data = obj(r.data), message = obj(r.message)
    const context = obj(data.context)
    id ||= simple(r.sessionId) || simple(data.sessionId)
    workspace ||= simple(r.cwd) || simple(context.cwd) || simple(r.workingDirectory)
    branch = simple(r.gitBranch) || simple(context.branch) || branch
    model = simple(message.model) || simple(r.model) || simple(r.modelId) || simple(data.selectedModel) || model
    const role = message.role ?? r.role ?? r.type
    const modelReply = role === 'model' && (provider === 'qwen-code' || provider === 'gemini-cli')
    if (!modelReply && !['user', 'assistant', 'gemini', 'user.message', 'assistant.message'].includes(String(role))) continue
    const content = text(message.content ?? message.parts ?? r.content ?? r.parts ?? data.content).trim()
    if (!content) continue
    const user = role === 'user' || role === 'user.message'
    if (user) title ||= content.slice(0, 120)
    const part = `${user ? 'User' : 'Assistant'}: ${content}`
    parts.push(part); chars += part.length
    while (chars + 2 * (parts.length - 1) > 24000 || parts.length > 60) chars -= parts.shift()!.length
  }
  if (!parts.length) return null
  // Cursor uses the transcript filename as the session id. Other providers' filenames
  // (notably Copilot events.jsonl) are not valid CLI resume targets.
  return { harnessId: provider, sessionId: id || fallback, canResume: !!id || provider === 'cursor-cli',
    title: title || simple(root.summary) || fallback,
    workspace, updatedAt, model, branch, excerpt: parts.join('\n\n') }
}

export async function discoverPortable(provider: PortableProvider, workspace: string, signal?: AbortSignal, home = homedir()) {
  signal?.throwIfAborted()
  const root = resolve(home, portableRoots[provider])
  const sessions: PortableSession[] = []
  let skipped = 0, remaining = 5000, bytes = 48 * 1024 * 1024
  const files: { path: string; id: string; mtime: number; size: number }[] = []
  const base = await realpath(home)
  if (await realpath(root).catch(() => '') !== resolve(base, portableRoots[provider])) return { sessions, skipped }
  async function walk(folder: string, depth: number): Promise<void> {
    if (depth > 4 || remaining < 1) return
    const dir = await opendir(folder).catch(() => null)
    if (!dir) { skipped++; return }
    for await (const entry of dir) {
      signal?.throwIfAborted()
      if (--remaining < 0) break
      const path = join(folder, entry.name)
      if (entry.isDirectory()) { await walk(path, depth + 1); continue }
      if (!entry.isFile() || !/\.jsonl$|^session-.*\.json$/i.test(entry.name)) continue
      if (provider === 'cursor-cli' && !folder.split(/[\\/]/).includes('agent-transcripts')) continue
      if (provider === 'copilot' && entry.name !== 'events.jsonl') continue
      if ((provider === 'gemini-cli' || provider === 'qwen-code') && basename(folder) !== 'chats') continue
      const stats = await lstat(path).catch(() => null)
      if (!stats?.isFile() || stats.size > 8 * 1024 * 1024) { skipped++; continue }
      files.push({ path, id: entry.name.replace(/\.jsonl?$/, ''), mtime: stats.mtimeMs, size: stats.size })
    }
  }
  await walk(root, 0)
  for (const file of files.sort((a, b) => b.mtime - a.mtime)) {
    signal?.throwIfAborted()
    if (sessions.length >= 80 || file.size > bytes) { skipped++; continue }
    bytes -= file.size
    try {
      if (await realpath(file.path) !== join(base, portableRoots[provider], file.path.slice(root.length + 1))) continue
      const fd = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        if (!(await fd.stat()).isFile()) continue
        const data = Buffer.alloc(file.size)
        const { bytesRead } = await fd.read(data, 0, data.length, 0)
        const session = projectPortable(provider, data.toString('utf8', 0, bytesRead), file.id, new Date(file.mtime).toISOString())
        if (session && (!workspace || session.workspace === workspace)) sessions.push(session)
      } finally { await fd.close() }
    } catch { skipped++ }
  }
  return { sessions, skipped: skipped + (remaining <= 0 ? 1 : 0) }
}
