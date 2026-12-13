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
  stdin?: AsyncIterable<Buffer | string>
  sleep?: (ms: number) => Promise<void>
  /** Test seam for the authenticated runtime HTTP request function. */
  runtimeRequest?: RuntimeRequest
}

export const ROOM_CLI_USAGE = `Kun Rooms & 小 Kun:
  kun room list [--json]
  kun room agents [--archived] [--json]
  kun room status <room-id|kun> [--json]
  kun room send <room-id|kun> <message|-> [--wait] [--timeout-ms <ms>] [--request-id <id>] [--json]
  kun room look-around <room-id|kun> [--focus <text>] [--wait] [--timeout-ms <ms>] [--request-id <id>] [--json]
  kun room export <agent-id|kun> [--out <dir>] [--json]
  kun room import <agent-id|kun> [--soul <path>] [--memory <path>] [--request-id <id>] [--json]
  kun room trigger <room-id|kun> --source <src> --event <name> --title <text>
                   [--summary <text>] [--url <url>] [--actor <name>] [--repo <name>]
                   [--dedupe-key <key>] [--mode message|look_around] [--wait] [--timeout-ms <ms>]
                   [--request-id <id>] [--json]
  kun room triggers <room-id|kun> [--limit <n>] [--json]

Options:   --data-dir <path>
Shorthand: pass \`kun\` as <room-id> or <agent-id> to target the default 小 Kun conversation/agent.
Sources:   github | slack | linear | feishu | dingtalk | weixin | custom
`

const BOOL_FLAGS = new Set(['--json', '--archived', '--wait', '--help', '-h'])
const VALUE_FLAGS = new Set([
  '--data-dir', '--request-id', '--focus', '--out', '--soul', '--memory',
  '--source', '--event', '--title', '--summary', '--url', '--actor', '--repo',
  '--dedupe-key', '--mode', '--limit', '--timeout-ms'
])

type ParsedArgs = {
  flags: Record<string, string | boolean>
  positional: string[]
}

function parseRoomCliArgs(argv: readonly string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {}
  const positional: string[] = []
  let sub: string | undefined
  let afterTarget = false
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    if (token === '--') {
      positional.push(...argv.slice(index + 1))
      break
    }
    const eq = token.startsWith('--') ? token.indexOf('=') : -1
    const name = eq > 0 ? token.slice(0, eq) : token
    const inlineValue = eq > 0 ? token.slice(eq + 1) : undefined

    if (BOOL_FLAGS.has(name) && inlineValue === undefined) {
      flags[name] = true
      continue
    }
    if (VALUE_FLAGS.has(name)) {
      if (inlineValue !== undefined) {
        flags[name] = inlineValue
      } else {
        if (index + 1 >= argv.length) throw new Error(`Missing value for ${name}`)
        flags[name] = argv[++index]!
      }
      continue
    }
    // Preserve `-...` message tokens in `kun room send <target> - bullet text`.
    if (sub === 'send' && afterTarget) {
      positional.push(token)
      continue
    }
    if (token.startsWith('--') || token === '-h') {
      if (inlineValue === undefined && index + 1 < argv.length && !argv[index + 1]!.startsWith('-')) {
        index += 1
      }
      continue
    }
    positional.push(token)
    if (!sub) sub = token
    else afterTarget = true
  }
  return { flags, positional }
}

const strFlag = (flags: Record<string, string | boolean>, name: string): string | undefined => {
  const val = flags[name]
  return typeof val === 'string' ? val : undefined
}

const isKunAlias = (target: string | undefined): boolean =>
  target !== undefined && ['kun', 'xiaokun', '小kun'].includes(target.trim().toLowerCase().replace(/[\s_-]+/g, ''))

async function readStdinText(stdin: AsyncIterable<Buffer | string> | undefined): Promise<string> {
  if (!stdin) throw new Error('stdin is unavailable for `-` message input')
  const chunks: Buffer[] = []
  for await (const chunk of stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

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

type DirectState = {
  active?: { id?: string; status?: string; error?: string }
  requests?: Array<{ id?: string; clientRequestId?: string; status?: string; error?: string }>
  approvals?: unknown[]
  userInputs?: unknown[]
}

type WaitResult =
  | { state: 'completed'; reply?: { id?: string; body?: string; authorLabelSnapshot?: string; createdAt?: string } }
  | { state: 'attention'; reason: string }
  | { state: 'failed'; error: string }

async function waitForRoomSettlement(
  request: RuntimeRequest,
  roomId: string,
  target: { requestId?: string; clientRequestId?: string },
  timeoutMs: number,
  sleep: (ms: number) => Promise<void>
): Promise<WaitResult> {
  const enc = encodeURIComponent(roomId)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const direct = await json(request, `/v1/rooms/${enc}/direct`) as DirectState
    const requests = Array.isArray(direct.requests) ? direct.requests : []
    const matched = requests.find((item) =>
      (target.requestId && item.id === target.requestId) ||
      (target.clientRequestId && item.clientRequestId === target.clientRequestId)
    )
    const activeSame = direct.active && (!target.requestId || direct.active.id === target.requestId)
    if (activeSame && ((direct.approvals?.length ?? 0) > 0 || (direct.userInputs?.length ?? 0) > 0)) {
      return { state: 'attention', reason: 'Waiting for user approval/input in Kun' }
    }
    const status = matched?.status ?? (activeSame ? direct.active?.status : undefined)
    if (status === 'completed') {
      const page = await json(request, `/v1/rooms/${enc}/messages?limit=10`) as {
        messages?: Array<{ id?: string; authorKind?: string; status?: string; body?: string; authorLabelSnapshot?: string; createdAt?: string }>
      }
      const reply = (page.messages ?? []).find((m) =>
        m.authorKind !== 'user' && m.authorKind !== 'system' && m.status === 'final'
      )
      return { state: 'completed', reply }
    }
    if (status === 'failed' || status === 'cancelled' || status === 'recovery_required') {
      return { state: 'failed', error: matched?.error || `Request ended with status: ${status}` }
    }
    if (Date.now() >= deadline) {
      return { state: 'failed', error: `Timed out waiting for room ${roomId} after ${timeoutMs} ms` }
    }
    await sleep(500)
  }
}

function writeWaitOutcome(io: RoomCliIo, asJson: boolean, dispatchData: Record<string, unknown>, outcome: WaitResult): number {
  if (outcome.state === 'attention') {
    if (asJson) io.stdout.write(JSON.stringify({ ...dispatchData, wait: outcome }, null, 2) + '\n')
    else io.stderr.write(`${outcome.reason}\n`)
    return 3
  }
  if (outcome.state === 'failed') {
    if (asJson) io.stdout.write(JSON.stringify({ ...dispatchData, wait: outcome }, null, 2) + '\n')
    else io.stderr.write(`kun room: ${outcome.error}\n`)
    return 1
  }
  if (asJson) {
    io.stdout.write(JSON.stringify({ ...dispatchData, reply: outcome.reply ?? null }, null, 2) + '\n')
  } else {
    io.stdout.write((outcome.reply?.body ?? '(completed with no message)') + '\n')
  }
  return 0
}

export async function runRoomCliCommand(argv: readonly string[], io: RoomCliIo): Promise<number> {
  if (!argv.length || argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') {
    io.stdout.write(ROOM_CLI_USAGE)
    return 0
  }
  try {
    const { flags, positional } = parseRoomCliArgs(argv)
    const asJson = Boolean(flags['--json'])
    const wait = Boolean(flags['--wait'])
    const rawTimeout = strFlag(flags, '--timeout-ms')
    const timeoutMs = rawTimeout ? Math.max(1_000, Number(rawTimeout) || 120_000) : 120_000
    const sleep = io.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
    const dataDir = strFlag(flags, '--data-dir')
    const env = dataDir ? { ...io.env, KUN_DATA_DIR: dataDir } : io.env
    const [sub, target, ...rest] = positional
    const request = io.runtimeRequest ?? await discoveredRuntimeRequest(env)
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
      const archived = flags['--archived'] ? 'true' : 'false'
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
      const active = data.active as { status?: string } | undefined
      io.stdout.write(`Room: ${roomId}\n  state: ${active?.status ?? 'idle'}\n  workspace: ${workspace.path ?? '-'}\n  pendingCount: ${String(data.pendingCount ?? 0)}\n`)
      return 0
    }

    if (sub === 'send') {
      const roomId = await resolveRoomId(request, target)
      const rawMessage = rest.join(' ')
      const message = (rawMessage === '-' ? await readStdinText(io.stdin) : rawMessage).trim()
      if (!message) throw new Error('Usage: kun room send <room-id|kun> <message|->')
      const clientRequestId = strFlag(flags, '--request-id') ?? `cli-send-${randomUUID()}`
      const data = await json(request, `/v1/rooms/${enc(roomId)}/messages`, 'POST', {
        clientRequestId,
        body: message,
        mentionMemberIds: [],
        attachmentIds: []
      })
      if (wait) {
        const outcome = await waitForRoomSettlement(request, roomId, { clientRequestId }, timeoutMs, sleep)
        return writeWaitOutcome(io, asJson, data, outcome)
      }
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      const msg = (data.message ?? {}) as { id?: string }
      io.stdout.write(`Sent to ${roomId}${msg.id ? ` (message: ${msg.id})` : ''}\n`)
      return 0
    }

    if (sub === 'look-around') {
      const roomId = await resolveRoomId(request, target)
      const focus = strFlag(flags, '--focus')
      const clientRequestId = strFlag(flags, '--request-id') ?? `cli-patrol-${randomUUID()}`
      const data = await json(request, `/v1/rooms/${enc(roomId)}/direct/look-around`, 'POST', {
        clientRequestId,
        ...(focus ? { focus } : {})
      })
      if (wait) {
        const requestId = typeof data.requestId === 'string' ? data.requestId : undefined
        const outcome = await waitForRoomSettlement(request, roomId, { requestId, clientRequestId }, timeoutMs, sleep)
        return writeWaitOutcome(io, asJson, data, outcome)
      }
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      io.stdout.write(`Look-around queued for ${roomId} (request: ${String(data.requestId ?? '-')})\n`)
      return 0
    }

    if (sub === 'export') {
      const agentId = await resolveAgentId(request, target)
      const data = await json(request, `/v1/agents/${enc(agentId)}/markdown`)
      const outDir = strFlag(flags, '--out')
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
      const soulPath = strFlag(flags, '--soul')
      const memoryPath = strFlag(flags, '--memory')
      if (!soulPath && !memoryPath) throw new Error('Provide --soul <path> and/or --memory <path>')
      const base = io.cwd?.() ?? process.cwd()
      const payload: Record<string, unknown> = {
        clientRequestId: strFlag(flags, '--request-id') ?? `cli-import-${randomUUID()}`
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
      const source = strFlag(flags, '--source')
      const event = strFlag(flags, '--event')
      const title = strFlag(flags, '--title')
      if (!source || !event || !title) {
        throw new Error('Usage: kun room trigger <room-id|kun> --source <src> --event <name> --title <text>')
      }
      const summary = strFlag(flags, '--summary')
      const url = strFlag(flags, '--url')
      const actor = strFlag(flags, '--actor')
      const repository = strFlag(flags, '--repo')
      const dedupeKey = strFlag(flags, '--dedupe-key')
      const mode = strFlag(flags, '--mode')
      const clientRequestId = strFlag(flags, '--request-id') ?? `cli-trigger-${randomUUID()}`
      const data = await json(request, `/v1/rooms/${enc(roomId)}/triggers`, 'POST', {
        clientRequestId,
        source, event, title,
        ...(summary ? { summary } : {}),
        ...(url ? { url } : {}),
        ...(actor ? { actor } : {}),
        ...(repository ? { repository } : {}),
        ...(dedupeKey ? { dedupeKey } : {}),
        ...(mode ? { mode } : {})
      })
      const trigger = (data.trigger ?? {}) as { id?: string; requestId?: string }
      if (wait) {
        const outcome = await waitForRoomSettlement(request, roomId, { requestId: trigger.requestId, clientRequestId }, timeoutMs, sleep)
        return writeWaitOutcome(io, asJson, data, outcome)
      }
      if (asJson) { io.stdout.write(JSON.stringify(data, null, 2) + '\n'); return 0 }
      io.stdout.write(`${data.deduplicated ? 'Deduplicated' : 'Dispatched'} trigger ${trigger.id ?? '-'} in ${roomId} (request: ${trigger.requestId ?? '-'})\n`)
      return 0
    }

    if (sub === 'triggers') {
      const roomId = await resolveRoomId(request, target)
      const limit = strFlag(flags, '--limit')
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
