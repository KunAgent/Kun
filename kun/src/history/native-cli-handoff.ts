import { createHmac, randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import type { CodexSessionSummary } from '../contracts/history-reference.js'
import type { ThreadRecord } from '../contracts/threads.js'
import { PROOF_TTL_MS } from '../harness/harness-readiness.js'
import { delegatedCredentialIdentity, type DelegatedSessionBinding } from '../runtime/delegated-session-binding.js'
import type { ServerRuntime } from '../server/routes/server-runtime.js'
import { referenceFromIndex } from './codex-history.js'
import { historySourceAdapter } from './history-source-adapter.js'

export type NativeCli = 'codex' | 'claude-code'
export const isNativeCli = (id: string): id is NativeCli => id === 'codex' || id === 'claude-code'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Selection = { provider: NativeCli; workspace: string; sessionId: string; path: string; stamp: string; profile: string; expires: number }

/** Only the local system-login profile. No test(), status(), launches, secret or account data in the response. */
async function verifiedProfile(runtime: ServerRuntime, provider: NativeCli, workspace: string) {
  const harnesses = runtime.harnesses
  const definition = harnesses?.catalog.get(provider)
  const readiness = harnesses?.readiness
  const codex = provider === 'codex'
  // In single-engine mode the default Claude route may inject a managed token
  // and a private config directory instead of using the ambient CLI login.
  if (!codex && process.env.KUN_RUNTIME_PROVIDER_KIND === 'agent-sdk') return
  const overrides = codex ? ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY', 'KUN_CODEX_BINARY']
    : ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
      'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'KUN_CLAUDE_BINARY']
  const configHome = codex ? process.env.CODEX_HOME : process.env.CLAUDE_CONFIG_DIR
  const home = join(homedir(), codex ? '.codex' : '.claude')
  if (!readiness || !definition?.builtin || definition.transport !== (codex ? 'codex-app-server' : 'agent-sdk') ||
      definition.launch?.secretEnv?.length || Object.keys(definition.launch?.env ?? {}).length ||
      (configHome && configHome !== home) || overrides.some(key => process.env[key]) ||
      !isAbsolute(workspace) || /^[\\/]{2}|\p{Cc}/u.test(workspace) || resolve(workspace) !== workspace ||
      await realpath(workspace) !== workspace || !(await stat(workspace)).isDirectory()) return
  const root = join(home, codex ? 'sessions' : 'projects')
  if (await realpath(home) !== home || await realpath(root) !== root) return
  const route = { harnessId: provider, credentialMode: 'native-login' as const, model: 'default' }
  const signature = readiness.configurationSignature(route)
  if (!signature || signature === 'missing') return
  const profiles = await readiness.readyProfiles(provider)
  const proof = profiles.find(p => p.harnessId === provider && p.credentialMode === 'native-login' &&
    (!p.providerId || p.providerId === 'default') && !p.gatewayBinding && p.readiness?.usable &&
    p.readiness.authentication === 'verified' && Date.parse(p.expiresAt) > Date.now())
  const age = Date.now() - Date.parse(proof?.readiness?.checkedAt ?? '')
  if (!(age >= 0 && age < PROOF_TTL_MS) || readiness.configurationSignature(route) !== signature) return
  return { profile: signature, root }
}

async function fileStamp(root: string, path: string) {
  if (!path.startsWith(root + sep) || await realpath(path) !== path) return
  const info = await stat(path, { bigint: true })
  if (!info.isFile() || info.nlink !== 1n || info.size <= 0n || info.size > 128n * 1024n * 1024n) return
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
}

function matches(row: CodexSessionSummary, provider: NativeCli, workspace: string) {
  const file = basename(row.path)
  return !row.archived && row.workspace === workspace && uuid.test(row.sessionId) &&
    (provider === 'codex' ? file.endsWith(`-${row.sessionId}.jsonl`) : file === `${row.sessionId}.jsonl`)
}

async function snapshot(runtime: ServerRuntime, selected: Selection) {
  const { provider, workspace, path, sessionId, stamp } = selected
  const active = await verifiedProfile(runtime, provider, workspace)
  if (!active || active.profile !== selected.profile || selected.expires <= Date.now() || await fileStamp(active.root, path) !== stamp) return
  const index = await historySourceAdapter(provider).index(path, { localSession: { id: sessionId, workspace } })
  const tail = index.turns.at(-1)
  if (!tail?.complete || index.sessionId !== sessionId || index.workspace !== workspace ||
      index.turns.some(turn => turn.workspace !== workspace) || index.warnings.some(w => /malformed|incomplete|missing/i.test(w)) ||
      await fileStamp(active.root, path) !== stamp) return
  return referenceFromIndex(index, tail, provider)
}

/** Opaque, bounded, process-local picks. A branch never adopts the CLI session ID as a Kun binding. */
export class NativeCliHandoff {
  private readonly listed = new Map<string, Selection>()
  private readonly revisionKey = randomUUID()
  constructor(private readonly runtime: ServerRuntime) {}

  async discover(provider: NativeCli, workspace: string, signal: AbortSignal) {
    const history = this.runtime.historyReferences
    if (!history?.isEnabled(provider)) return { sessions: [], blocked: 'labs' }
    const active = await verifiedProfile(this.runtime, provider, workspace)
    if (!active) return { sessions: [], blocked: 'profile' }
    const rows = await history.discover({ cwd: workspace, limit: 100 }, provider)
    const sessions = []
    for (const row of rows) {
      signal.throwIfAborted()
      if (!matches(row, provider, workspace)) continue
      const stamp = await fileStamp(active.root, row.path).catch(() => undefined)
      if (!stamp) continue
      const nativeKey = randomUUID()
      this.listed.set(nativeKey, { provider, workspace, sessionId: row.sessionId, path: row.path, stamp,
        profile: active.profile, expires: Date.now() + 300_000 })
      sessions.push({ nativeKey, harnessId: provider, sessionId: row.sessionId, workspace,
        updatedAt: row.updatedAt, title: row.title, canResume: false })
    }
    while (this.listed.size > 500) this.listed.delete(this.listed.keys().next().value!)
    return { sessions, skipped: rows.length - sessions.length }
  }

  async branch(nativeKey: string, workspace: string, signal: AbortSignal) {
    const pick = this.listed.get(nativeKey)
    const history = this.runtime.historyReferences
    if (!pick || pick.workspace !== workspace || !history?.isEnabled(pick.provider)) return
    const reference = await snapshot(this.runtime, pick)
    if (!reference || (await verifiedProfile(this.runtime, pick.provider, workspace))?.profile !== pick.profile) return
    signal.throwIfAborted()
    const { thread } = await history.createNativeBranch(reference, `cli:${nativeKey}`)
    if (thread.workspace !== workspace || thread.harnessId !== pick.provider || thread.accountId || thread.providerId ||
        thread.executionConfig?.route.credentialMode !== 'native-login') return
    return { threadId: thread.id }
  }

  async terminal(provider: NativeCli, thread: ThreadRecord, binding: DelegatedSessionBinding, workspace?: string) {
    const last = thread.turns.at(-1)
    const route = thread.executionConfig?.route
    const sessionId = binding.nativeSessionId
    const codex = provider === 'codex'
    if (!workspace || workspace !== thread.workspace || !sessionId || !uuid.test(sessionId) ||
        !last || last.credentialMode !== 'native-login' || last.gatewayBinding || last.accountId || last.actingModelRoute?.accountId ||
        thread.accountId || thread.taskWorkspaceId || thread.remoteFork || thread.remoteRewind || thread.pendingExecutionConfig ||
        (thread.harnessId && thread.harnessId !== provider) || (route && (route.credentialMode !== 'native-login' || route.harnessId !== provider || route.gatewayBinding)) ||
        [thread.providerId, route?.providerId, last.providerId, last.actingModelRoute?.providerId].some(id => id && id !== 'default') ||
        binding.providerKind !== (codex ? 'codex-app-server' : 'agent-sdk') || binding.providerId !== (codex ? 'codex' : 'default') ||
        binding.credentialIdentity !== delegatedCredentialIdentity({ providerId: codex ? 'native-login:codex' : 'default' })) return
    const active = await verifiedProfile(this.runtime, provider, workspace)
    if (!active) return
    const rows = await historySourceAdapter(provider).discover({ nativeSessionId: sessionId })
    const row = rows[0]
    if (rows.length !== 1 || !row || row.sessionId !== sessionId || !matches(row, provider, workspace)) return
    const stamp = await fileStamp(active.root, row.path)
    if (!stamp) return
    const reference = await snapshot(this.runtime, { provider, sessionId, workspace, path: row.path, stamp,
      profile: active.profile, expires: Date.now() + 30_000 })
    if (!reference || (await verifiedProfile(this.runtime, provider, workspace))?.profile !== active.profile) return
    // A new proof for a different login, a rebind, or even a suffix-only edit must
    // invalidate a displayed action. Never expose the profile fingerprint itself.
    const revision = createHmac('sha256', this.revisionKey).update(JSON.stringify([
      thread.id, last.id, binding.generation, active.profile, row.path, stamp, reference.id
    ])).digest('hex')
    return { harnessId: provider, sessionId, workspace, forkOnly: true, revision }
  }
}
