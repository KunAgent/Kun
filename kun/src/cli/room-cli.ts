import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { RuntimeRequest } from '../agent-wiring/bridge.js'
import { discoveredRuntimeRequest, json, table } from './gateway-cli.js'

/**
 * `kun room` / `kun rooms` — headless CLI for Kun Rooms & 小 Kun.
 * Talks exclusively to the running runtime's authenticated local HTTP API,
 * reusing discovery and Bearer auth without touching state files directly.
 */
export type RoomCliIo = {
  stdout: { write(text: string): unknown }
  stderr: { write(text: string): unknown }
  env: Record<string, string | undefined>
  cwd?: () => string
  /** Test seam for the authenticated runtime HTTP request function. */
  runtimeRequest?: RuntimeRequest
}

export const ROOM_CLI_USAGE = `Kun Rooms & 小 Kun:
  kun room list [--json]
  kun room agents [--archived] [--json]
  kun room status <room-id|kun> [--json]
  kun room send <room-id|kun> <message> [--request-id <id>] [--json]
  kun room look-around <room-id|kun> [--focus <text>] [--request-id <id>] [--json]
  kun room export <agent-id|kun> [--out <dir>] [--json]
  kun room import <agent-id|kun> [--soul <path>] [--memory <path>] [--request-id <id>] [--json]
  kun room trigger <room-id|kun> --source <src> --event <name> --title <text>
                   [--summary <text>] [--url <url>] [--actor <name>] [--repo <name>]
                   [--dedupe-key <key>] [--mode message|look_around] [--request-id <id>] [--json]
  kun room triggers <room-id|kun> [--limit <n>] [--json]

Shorthand: pass \`kun\` as <room-id> or <agent-id> to target the default 小 Kun conversation/agent.
Sources:   github | slack | linear | feishu | dingtalk | weixin | custom
`

const BOOL_FLAGS = new Set(['--json', '--archived', '--help', '-h'])

function flag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name)
  if (index < 0 || index + 1 >= argv.length) return undefined
  return argv[index + 1]
}

function positional(argv: readonly string[]): string[] {
  const out: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    if (token === '--') { out.push(...argv.slice(index + 1)); break }
    if (token.startsWith('--') || token === '-h') {
      if (!BOOL_FLAGS.has(token)) index += 1
      continue
    }
    out.push(token)
  }
  return out
}

const isKunAlias = (target: string | undefined): boolean =>
  target !== undefined && ['kun', 'xiaokun', 'xiao-kun', '小kun'].includes(target.trim().toLowerCase())

async function resolveDefaultKun(request: RuntimeRequest): Promise<{ agentId: string; roomId: string }> {
  let state = await json(request, '/v1/agents/chat-entry')
  if (!state.initialized || typeof state.agentId !== 'string' || typeof state.roomId !== 'string') {
    state = await json(request, '/v1/agents/chat-entry', 'POST', {
      clientRequestId: `cli-init-${randomUUID()}`,
      action: 'initialize'
    })
  }
  if (typeof state.agentId !== 'string' || typeof state.roomId !== 'string') {
    throw new Error('Default 小 Kun conversation could not be resolved')
  }
  return { agentId: state.agentId, roomId: state.roomId }
}

async function resolveRoomId(request: RuntimeRequest, raw: string | undefined): Promise<string> {
  if (!raw?.trim()) throw new Error('Missing <room-id|kun>')
  return isKunAlias(raw) ? (await resolveDefaultKun(request)).roomId : raw.trim()
}

async function resolveAgentId(request: RuntimeRequest, raw: string | undefined): Promise<string> {
  if (!raw?.trim()) throw new Error('Missing <agent-id|kun>')
  return isKunAlias(raw) ? (await resolveDefaultKun(request)).agentId : raw.trim()
}

export async function runRoomCliCommand(argv: readonly string[], io: RoomCliIo): Promise<number> {
  if (!argv.length || argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') {
    io.stdout.write(ROOM_CLI_USAGE)
    return 0
  }
  const asJson = argv.includes('--json')
  const pos = positional(argv)
  const [sub, target, ...rest] = pos
  try {
    const request = io.runtimeRequest ?? await discoveredRuntimeRequest(io.env)
    const enc = encodeURIComponent

    if (sub === 'list' || sub === 'ls') {
      const data = await json(request, '/v1/rooms/sidebar?limit=100')
      const entries = (Array.isArray(data.entries) ? data.entries : []) as Record<string, unknown>[]
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      if (!entries.length) { io.stdout.write('No rooms found.\n'); return 0 }
      io.stdout.write(table([
        ['ROOM', 'KIND', 'NAME', 'AGENT'],
        ...entries.map((entry) => [
          String(entry.roomId ?? '-'),
          String(entry.kind ?? '-'),
          String(entry.name ?? entry.title ?? '-'),
          String(entry.agentId ?? '-')
        ])
      ]))
      return 0
    }

    if (sub === 'agents') {
      const archived = argv.includes('--archived') ? 'true' : 'false'
      const data = await json(request, `/v1/agents?limit=100&archived_only=${archived}`)
      const agents = (Array.isArray(data.agents) ? data.agents : []) as Record<string, unknown>[]
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      if (!agents.length) { io.stdout.write('No agents found.\n'); return 0 }
      io.stdout.write(table([
        ['AGENT', 'NAME', 'ENGINE', 'ROLE', 'REV'],
        ...agents.map((agent) => {
          const executor = agent.executor as { harnessId?: string; model?: string } | undefined
          return [
            String(agent.id ?? '-'),
            String(agent.name ?? '-'),
            executor?.harnessId ? `${executor.harnessId}:${executor.model ?? ''}` : 'kun',
            String(agent.defaultRole ?? '-'),
            String(agent.revision ?? 0)
          ]
        })
      ]))
      return 0
    }

    if (sub === 'status') {
      const roomId = await resolveRoomId(request, target)
      const data = await json(request, `/v1/rooms/${enc(roomId)}/direct`)
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      const workspace = (data.workspace ?? {}) as { path?: string }
      const active = Array.isArray(data.activeRequests) ? data.activeRequests.length : 0
      io.stdout.write(`Room: ${roomId}\n  state: ${String(data.state ?? data.status ?? 'unknown')}\n  workspace: ${workspace.path ?? '-'}\n  activeRequests: ${active}\n`)
      return 0
    }

    if (sub === 'send') {
      const roomId = await resolveRoomId(request, target)
      const message = rest.join(' ').trim()
      if (!message) throw new Error('Usage: kun room send <room-id|kun> <message>')
      const clientRequestId = flag(argv, '--request-id') ?? `cli-send-${randomUUID()}`
      const data = await json(request, `/v1/rooms/${enc(roomId)}/messages`, 'POST', {
        clientRequestId,
        body: message,
        mentionMemberIds: [],
        attachmentIds: []
      })
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      const msg = (data.message ?? {}) as { id?: string }
      io.stdout.write(`Sent to ${roomId}${msg.id ? ` (message: ${msg.id})` : ''}\n`)
      return 0
    }

    if (sub === 'look-around') {
      const roomId = await resolveRoomId(request, target)
      const focus = flag(argv, '--focus')
      const clientRequestId = flag(argv, '--request-id') ?? `cli-patrol-${randomUUID()}`
      const data = await json(request, `/v1/rooms/${enc(roomId)}/direct/look-around`, 'POST', {
        clientRequestId,
        ...(focus ? { focus } : {})
      })
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      io.stdout.write(`Look-around queued for ${roomId} (request: ${String(data.requestId ?? '-')})\n`)
      return 0
    }

    if (sub === 'export') {
      const agentId = await resolveAgentId(request, target)
      const data = await json(request, `/v1/agents/${enc(agentId)}/markdown`)
      const outDir = flag(argv, '--out')
      if (outDir) {
        const dir = resolve(io.cwd?.() ?? process.cwd(), outDir)
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, 'SOUL.md'), String(data.soulMarkdown ?? ''), 'utf8')
        await writeFile(join(dir, 'MEMORY.md'), String(data.memoryMarkdown ?? ''), 'utf8')
        if (asJson) { io.stdout.write(JSON.stringify({ ...data, outDir: dir }, null, 2) + '\n'); return 0 }
        io.stdout.write(`Exported SOUL.md and MEMORY.md (${String(data.memoryCount ?? 0)} memories) to ${dir}\n`)
        return 0
      }
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      io.stdout.write(`=== SOUL.md ===\n${String(data.soulMarkdown ?? '')}\n=== MEMORY.md ===\n${String(data.memoryMarkdown ?? '')}`)
      return 0
    }

    if (sub === 'import') {
      const agentId = await resolveAgentId(request, target)
      const soulPath = flag(argv, '--soul')
      const memoryPath = flag(argv, '--memory')
      if (!soulPath && !memoryPath) throw new Error('Provide --soul <path> and/or --memory <path>')
      const base = io.cwd?.() ?? process.cwd()
      const payload: Record<string, unknown> = {
        clientRequestId: flag(argv, '--request-id') ?? `cli-import-${randomUUID()}`
      }
      if (soulPath) {
        const current = await json(request, `/v1/agents/${enc(agentId)}`)
        const agent = (current.agent ?? {}) as { revision?: number }
        if (typeof agent.revision !== 'number') throw new Error('Could not read current agent revision')
        payload.expectedRevision = agent.revision
        payload.soulMarkdown = await readFile(resolve(base, soulPath), 'utf8')
      }
      if (memoryPath) payload.memoryMarkdown = await readFile(resolve(base, memoryPath), 'utf8')
      const data = await json(request, `/v1/agents/${enc(agentId)}/markdown/import`, 'POST', payload)
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      const mem = (data.memory ?? {}) as { candidatesCreated?: number; skippedDuplicates?: number; skippedFiltered?: number }
      io.stdout.write(`Imported for ${agentId}: profileUpdated=${Boolean(data.profileUpdated)}, candidatesCreated=${mem.candidatesCreated ?? 0}, skippedDuplicates=${mem.skippedDuplicates ?? 0}, skippedFiltered=${mem.skippedFiltered ?? 0}\n`)
      return 0
    }

    if (sub === 'trigger') {
      const roomId = await resolveRoomId(request, target)
      const source = flag(argv, '--source')
      const event = flag(argv, '--event')
      const title = flag(argv, '--title')
      if (!source || !event || !title) {
        throw new Error('Usage: kun room trigger <room-id|kun> --source <src> --event <name> --title <text>')
      }
      const summary = flag(argv, '--summary')
      const url = flag(argv, '--url')
      const actor = flag(argv, '--actor')
      const repository = flag(argv, '--repo')
      const dedupeKey = flag(argv, '--dedupe-key')
      const mode = flag(argv, '--mode')
      const data = await json(request, `/v1/rooms/${enc(roomId)}/triggers`, 'POST', {
        clientRequestId: flag(argv, '--request-id') ?? `cli-trigger-${randomUUID()}`,
        source, event, title,
        ...(summary ? { summary } : {}),
        ...(url ? { url } : {}),
        ...(actor ? { actor } : {}),
        ...(repository ? { repository } : {}),
        ...(dedupeKey ? { dedupeKey } : {}),
        ...(mode ? { mode } : {})
      })
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      const trigger = (data.trigger ?? {}) as { id?: string; requestId?: string }
      io.stdout.write(`${data.deduplicated ? 'Deduplicated' : 'Dispatched'} trigger ${trigger.id ?? '-'} in ${roomId} (request: ${trigger.requestId ?? '-'})\n`)
      return 0
    }

    if (sub === 'triggers') {
      const roomId = await resolveRoomId(request, target)
      const limit = flag(argv, '--limit')
      const qs = limit ? `?limit=${enc(limit)}` : ''
      const data = await json(request, `/v1/rooms/${enc(roomId)}/triggers${qs}`)
      const triggers = (Array.isArray(data.triggers) ? data.triggers : []) as Record<string, unknown>[]
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      if (!triggers.length) { io.stdout.write('No inbound triggers recorded.\n'); return 0 }
      io.stdout.write(table([
        ['RECEIVED', 'SOURCE', 'EVENT', 'MODE', 'TITLE'],
        ...triggers.map((item) => [
          String(item.receivedAt ?? '-'),
          String(item.source ?? '-'),
          String(item.event ?? '-'),
          String(item.mode ?? '-'),
          String(item.title ?? '-')
        ])
      ]))
      return 0
    }

    io.stderr.write(`kun room: unknown subcommand: ${sub ?? ''}\n${ROOM_CLI_USAGE}`)
    return 2
  } catch (error) {
    io.stderr.write(`kun room: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}
