import { redactSecretText, REDACTED_SECRET } from '../config/secret-redaction.js'

/** Only derived facts cross this boundary. No history handles, prompts, file contents or commands. */
export type TaskPacket = {
  goal: string
  done: string[]
  todo: string[]
  constraints: string[]
  files: string[]
  tests: { runner: string; exitCode: number }[]
}

type Evidence = {
  kind: string
  status?: string
  toolKind?: string
  filePath?: string
  meta?: Record<string, unknown>
}

type PacketInput = {
  workspace?: string
  goal?: string
  sandbox?: string
  tasks: readonly { content: string; status: string; taskStatus?: string }[]
  blocks: readonly Evidence[]
}

export const summaryLimit = 4000

/** Scrub *before* truncation, including on the edited-text path. Never look up account secrets. */
export function reviewedSummary(text: string): string {
  const clean = text.replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/-----BEGIN [^\n-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n-]*PRIVATE KEY-----|$)/gi, REDACTED_SECRET)
    .replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, REDACTED_SECRET)
    .replace(/\b[a-z][\w+.-]*:\/\/[^\s<>]+/gi, REDACTED_SECRET)
    .replace(/(^|[\s"'`(=：:])(?:[A-Za-z]:[\\/]|\/|~[\\/]|\\\\)\S+/g, `$1${REDACTED_SECRET}`)
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|AKIA|ASIA|AIza|eyJ)[A-Za-z0-9_+./=-]{6,}/g, REDACTED_SECRET)
    .replace(/(?:密码|密钥|令牌|凭证|验证码|口令)["']?\s*[:=：]\s*[^\n]*/gi, REDACTED_SECRET)
    .replace(/--[\w-]{0,64}(?:key|secret|password|token|cookie)\s+[^\n]+/gi, REDACTED_SECRET)
    .replace(/(api[-_ ]?key|secret|password|passphrase|passwd|cookie|token|authorization|access[-_ ]?key|credentials?|private[-_ ]?key)["']?\s*[:=：]\s*[^\n]*/gi,
      `$1=${REDACTED_SECRET}`)
  return redactSecretText(clean.trim()).slice(0, summaryLimit)
}

/** Lexical containment only. Do not resolve links, touch the filesystem, or shorten outside paths. */
export function relativeChange(path: unknown, workspace?: string): string | undefined {
  if (typeof path !== 'string' || path.length > 2048) return
  let name = path.replaceAll('\\', '/')
  const root = workspace?.replaceAll('\\', '/').replace(/\/+$/, '')
  if (root && name.startsWith(`${root}/`)) name = name.slice(root.length + 1)
  name = name.replace(/^\.\//, '')
  if (!name || name.length > 180 || !/^[\p{L}\p{N}_ .@+()[\]/-]+$/u.test(name) ||
    name.split('/').some(part => !part || part.startsWith('.') || part !== part.trim()) ||
    /(?:password|secret|credential|private[-_]?key|api[-_]?key|token|id_(?:rsa|ed25519)|\.(?:pem|p12|pfx|key|env)(?:\.|$))/i.test(name) ||
    reviewedSummary(name) !== name) return
  return name
}

// Only identify a single known check. Never forward arguments, environment, cwd, stdout or stderr.
function testResult(meta: Evidence['meta']): TaskPacket['tests'][number] | undefined {
  const command = meta?.command
  const exitCode = meta?.exit_code ?? meta?.exitCode
  if (typeof command !== 'string' || command.length > 2048 || /[;&|<>`$\r\n]/.test(command) ||
    meta?.partial || meta?.stop_sent || typeof exitCode !== 'number' || !Number.isInteger(exitCode) ||
    exitCode < 0 || exitCode > 255) return
  const runner = /^(?:(?:npx|pnpm exec|yarn exec) |(?:\.\/)?node_modules\/\.bin\/)?(vitest|jest|pytest|python3? -m pytest|node --test|(?:npm|pnpm|yarn|bun) (?:run )?(?:test|typecheck(?::focused)?)|go test|cargo test)(?:\s|$)/.exec(command.trim())?.[1]
  if (runner) return { runner, exitCode }
}

export function extractTaskPacket(input: PacketInput): TaskPacket {
  const line = (value: string) => {
    const text = reviewedSummary(value).replace(/\s+/g, ' ')
    return text.length > 240 ? text.slice(0, 239) + '…' : text
  }
  const packet: TaskPacket = {
    goal: line(input.goal ?? ''), done: [], todo: [], constraints: [], files: [], tests: []
  }
  if (input.sandbox === 'read-only' || input.sandbox === 'workspace-write') packet.constraints.push(input.sandbox)
  for (const task of input.tasks) {
    if (task.taskStatus === 'cancelled') continue
    const list = task.status === 'completed' || task.taskStatus === 'succeeded' ? packet.done : packet.todo
    if (list.length >= 6) continue
    const content = line(task.content)
    if (content) list.push(content)
  }
  const add = (path: unknown) => {
    if (packet.files.length >= 10 || !input.workspace) return
    const file = relativeChange(path, input.workspace)
    if (file && !packet.files.includes(file)) packet.files.push(file)
  }
  for (const block of input.blocks.slice(-500).reverse()) {
    if (block.kind !== 'tool' || (block.status !== 'success' && block.status !== 'error')) continue
    const meta = block.meta
    if (block.toolKind === 'command_execution') {
      const test = testResult(meta)
      if (test && packet.tests.length < 5 && !(test.exitCode === 0 && block.status === 'error')) packet.tests.push(test)
      if (block.status === 'success' && Array.isArray(meta?.shellChangedPaths)) {
        for (const path of meta.shellChangedPaths.slice(0, 32)) add(path)
      }
    } else if (block.toolKind === 'file_change' && block.status === 'success' && meta?.noop !== true && meta?.changed !== false) {
      const presentation = meta?.toolPresentation as { kind?: string } | undefined
      if (presentation?.kind === 'read' || meta?.toolName === 'read_file' || meta?.toolName === 'read') continue
      add((meta?.fileState as { path?: unknown } | undefined)?.path ?? block.filePath)
    }
  }
  return packet
}
