import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { designOpenDocumentId, designOpenRequestId, designOpenScreenId, legacyDesignOpenDocumentId } from '../adapters/tool/design-open-tool.js'
import type { TurnItem } from '../contracts/items.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { WatchDesign } from '../contracts/session-watch.js'
import { interactionFingerprint } from '../rooms/room-interaction-store.js'

const Request = z.object({ requestId: z.string(), version: z.literal(2), status: z.literal('ready'), documentId: z.string(),
  title: z.string().min(1).max(120), screens: z.array(z.object({ artifactId: z.string(), name: z.string().min(1),
    relativePath: z.string(), width: z.number().positive(), height: z.number().positive() })).min(1).max(6) })

// Read inert bytes, never load the page, follow its references, or accept a path supplied by HTML.
export async function readWatchFile(path: string) {
  if (await realpath(path) !== path) throw new Error('Artifact path changed')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 1800000 || await realpath(path) !== path) throw new Error('Unsafe artifact file')
    const bytes = Buffer.alloc(stat.size + 1)
    if ((await file.read(bytes)).bytesRead !== stat.size) throw new Error('Incomplete artifact file')
    const after = await lstat(path)
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.ctimeMs !== stat.ctimeMs || after.size !== stat.size ||
        await realpath(path) !== path) throw new Error('Artifact changed while reading')
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, stat.size))
  } finally { await file.close() }
}

// design_open rewrites v1, whereas the desktop may have selected a different revision.
// Never let sidecar data supply an arbitrary file path.
async function currentBoard(root: string, artifactId: string, initial: string) {
  const sidecar = join(root, dirname(initial), 'meta.json')
  const exists = await lstat(sidecar).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (!exists) return initial
  const meta = z.object({ id: z.literal(artifactId), kind: z.literal('html'), relativePath: z.string(),
    versions: z.array(z.object({ relativePath: z.string() })) }).parse(JSON.parse(await readWatchFile(sidecar)))
  const prefix = initial.slice(0, -'v1.html'.length)
  if (!meta.relativePath.startsWith(prefix) || !/^v[1-9]\d*\.html$/.test(meta.relativePath.slice(prefix.length)) ||
      !meta.versions.some(v => v.relativePath === meta.relativePath)) throw new Error('Unknown desktop revision')
  return meta.relativePath
}

export async function readWatchDesign(thread: ThreadRecord, items: TurnItem[], previous?: WatchDesign,
  turnId = thread.turns.at(-1)?.id) {
  if (!turnId) return
  const requests = items.flatMap(item => {
    if (item.threadId !== thread.id || item.kind !== 'tool_result' || item.toolName !== 'design_open' || item.role !== 'tool' || item.status !== 'completed' || item.isError) return []
    const out = item.output as { ok?: boolean; status?: string; designRequest?: unknown } | undefined
    if (out?.ok !== true || out.status !== 'ready') return []
    const request = Request.parse(out.designRequest)
    if (request.requestId !== designOpenRequestId({ threadId: thread.id, turnId: item.turnId, activeToolCallId: item.callId },
      request.documentId)) throw new Error('Wrong design request')
    return [{ turnId: item.turnId, request }]
  })
  const current = requests.filter(r => r.turnId === turnId)
  const latest = current.at(-1)?.request
  if (!latest) return
  const { documentId, title } = latest
  if (current.some(r => r.request.documentId !== documentId) || previous && previous.documentId !== documentId) throw new Error('Ambiguous canvas')
  const boards = new Map<string, WatchDesign['screens'][number]>()
  for (const { request } of requests) {
    if (request.documentId !== documentId) continue
    if (designOpenDocumentId(thread.id) !== documentId && legacyDesignOpenDocumentId(thread.id, request.title) !== documentId) throw new Error('Wrong canvas owner')
    for (const { artifactId, ...screen } of request.screens) {
      if (artifactId !== designOpenScreenId(documentId, screen.name) || screen.relativePath !== `.kun-design/${documentId}/${artifactId}/v1.html`) throw new Error('Invalid board')
      boards.set(artifactId, screen)
    }
  }
  if (boards.size > 48) throw new Error('Canvas too large')
  const root = await realpath(thread.workspace), screens = [...boards.values()]
  const hashes: string[] = [], snippets: string[] = []
  let approvalBlocked: string | undefined
  for (const [artifactId, screen] of boards) {
    const initial = screen.relativePath
    screen.relativePath = await currentBoard(root, artifactId, initial)
    const html = await readWatchFile(join(root, screen.relativePath))
    if (await currentBoard(root, artifactId, initial) !== screen.relativePath) throw new Error('Desktop revision changed')
    hashes.push(interactionFingerprint(html))
    // Only self-contained boards are eligible. A remote or mutable dependency cannot be approved by its URL.
    if (/\b(?:src|srcset|poster|data|href)\s*=\s*(?!["'](?:data:|#))|@import|url\(\s*(?!["']?(?:data:|#))|<\s*(?:iframe|object|embed|base)\b|\b(?:fetch|import)\s*\(/i.test(html)) {
      approvalBlocked = '画板含未绑定的资源，请在原会话确认后实现。'
    }
    const structure = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/\s+/g, ' ')
    const limit = Math.floor(26000 / screens.length)
    snippets.push(`${screen.name} ${screen.width}×${screen.height}\n${structure.length <= limit ? structure : structure.slice(0, limit / 2) + '…[省略]…' + structure.slice(-limit / 2)}`)
  }
  const digest = interactionFingerprint([thread.id, title, documentId, screens, hashes])
  const version = previous ? previous.version + Number(previous.digest !== digest) : 1
  // Keep comparison metadata out of the approval digest. Never retain old HTML.
  const indexed = screens.map((screen, i) => ({ ...screen, contentId: hashes[i] }))
  let changes = previous?.changes
  if (previous && previous.digest !== digest) {
    const before = new Map(previous.screens.map(s => [s.name, s]))
    changes = previous.screens.every(s => s.contentId) ? {
      from: previous.version,
      added: indexed.filter(s => !before.has(s.name)).map(s => s.name),
      modified: indexed.filter(s => {
        const old = before.get(s.name)
        return old && (old.contentId !== s.contentId || old.width !== s.width || old.height !== s.height || old.relativePath !== s.relativePath)
      }).map(s => s.name),
      removed: previous.screens.filter(s => !indexed.some(next => next.name === s.name)).map(s => s.name)
    } : undefined
  }
  return { design: { digest, version, documentId, title, screens: indexed, changes, approvalBlocked }, material: snippets.join('\n'), approvalBlocked }
}
