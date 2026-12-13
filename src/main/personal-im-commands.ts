import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ImControl, ImOptions, ImPolicy } from '../shared/personal-im-commands'
import type { AppSettingsV1 } from '../shared/app-settings'
import type { PersonalImConnection } from './personal-agent-im-store'
import type { WorkflowRuntime } from './workflow-runtime'
import { describeImWorkflow, simulateImWorkflow } from './personal-im-workflow'

const ids = z.array(z.string().min(1).max(256)).max(8)
const binding = z.object({ id: z.string().min(1).max(256), digest: z.string().regex(/^[a-f0-9]{64}$/),
  command: z.string().regex(/^\/[\p{L}\p{N}_-]{1,32}$/u).refine(v => !/^\/(资料|help|帮助|stop|new|clear|cancel|approve|deny|status|start|model|switch|goal|reset|commands)$/i.test(v)) }).strict()
export const imPolicySchema = z.object({ revision: z.string().uuid().optional(), knowledge: z.boolean().optional(), selected: ids, allowed: ids, commands: z.boolean(), bindings: z.array(binding).max(32) }).strict()
export const imReceiptSchema = z.object({ key: z.string(), route: z.string(), version: z.string(), runId: z.custom<ReturnType<typeof randomUUID>>(v => typeof v === 'string' && z.string().uuid().safeParse(v).success).optional(),
  state: z.enum(['pending','sent','blocked','chat']) })
export const imControlSchema = z.object({ action: z.enum(['options','configure','simulate','citation']), nodeId: z.string().max(512).optional(), mountId: z.string().max(256).optional(), connectionId: z.string().min(1).max(128),
  roomId: z.string().min(1).max(128), cardId: z.string().min(1).max(128), policy: imPolicySchema.optional(),
  workflowId: z.string().max(256).optional(), input: z.string().max(4096).optional() }).strict()
export const imEvidenceSchema = z.object({ query: z.string().max(512), revision: z.string().uuid(),
  citations: z.array(z.object({ mountId: z.string(), nodeId: z.string(), title: z.string(), location: z.string() })).max(32) })
const empty = (): ImPolicy => ({ selected: [], allowed: [], knowledge: false, commands: false, bindings: [] })
type Host = {
  connections: PersonalImConnection[]; save: () => Promise<void>; active: () => boolean
  settings: () => Promise<AppSettingsV1>; runtime?: WorkflowRuntime
  api: <T>(suffix: string, data?: unknown) => Promise<T>; send: (text: string, current?: () => boolean) => Promise<void>
}
function eligible(settings: AppSettingsV1) {
  const list = settings.workflow?.enabled ? settings.workflow.workflows : []
  return list.filter(w => list.filter(other => other.id === w.id).length === 1)
    .flatMap(w => { const description = describeImWorkflow(w); return description ? [description] : [] })
}
export async function controlIm(c: PersonalImConnection, input: ImControl, host: Host): Promise<ImOptions> {
  if (!host.active() || c.id !== input.connectionId) throw new Error('Disconnected')
  const snapshot = c.policy
  const settings = await host.settings()
  const workflows = eligible(settings)
  const { libraries } = await host.api<Pick<ImOptions,'libraries'>>('/libraries').catch(() => ({ libraries: [] }))
  let preview: string | undefined
  if (input.action === 'citation') {
    const evidence = c.evidence
    const ref = evidence?.citations.find(r => r.nodeId === input.nodeId && r.mountId === input.mountId)
    if (!ref || !evidence || !snapshot || snapshot !== c.policy || evidence.revision !== snapshot.revision ||
        !snapshot.knowledge || !snapshot.allowed.includes(ref.mountId) || !snapshot.selected.includes(ref.mountId)) throw new Error('Revoked')
    const answer = await host.api<{ text: string; citations: ImOptions['citations'] }>('/knowledge', {
      senderId: c.ownerId, mountIds: [ref.mountId], query: evidence.query })
    const index = answer.citations.findIndex(r => r.nodeId === ref.nodeId && r.mountId === ref.mountId && r.location === ref.location)
    if (index < 0 || c.policy !== snapshot || c.evidence !== evidence) throw new Error('Source changed')
    preview = answer.text.split(/(?=^\[\d+\] )/m).find(block => block.startsWith(`[${index + 1}] `))
    if (!preview) throw new Error('Source changed')
  }
  if (input.action === 'simulate') {
    const workflow = settings.workflow.workflows.find(w => w.id === input.workflowId)
    if (!workflow || !workflows.some(w => w.id === workflow.id)) throw new Error('Unavailable')
    preview = simulateImWorkflow(workflow, input.input ?? '').output
  }
  if (input.action === 'configure') {
    const policy = imPolicySchema.parse(input.policy)
    if (!host.active() || new Set(policy.bindings.map(b => b.command.toLowerCase())).size !== policy.bindings.length ||
        policy.bindings.some(b => !workflows.some(w => w.id === b.id && w.digest === b.digest)) ||
        policy.selected.some(id => !libraries.some(l => l.id === id)) || policy.allowed.some(id => !policy.selected.includes(id))) throw new Error('Invalid access')
    if (c.policy !== snapshot || policy.revision !== snapshot?.revision) throw new Error('Refresh permissions')
    policy.revision = randomUUID()
    const previous = c.policy
    const room = host.connections.filter(other => other.roomId === c.roomId && other.enabled)
    const changed = JSON.stringify(previous?.selected ?? []) !== JSON.stringify(policy.selected)
    if (changed) for (const other of room) {
      const old = other.policy ?? empty()
      delete other.evidence
      other.policy = { ...old, revision: randomUUID(), selected: policy.selected, allowed: old.allowed.filter(id => policy.selected.includes(id)) }
    }
    delete c.evidence
    c.policy = policy
    try { await host.save() } catch (error) {
      for (const other of room) other.policy = empty()
      throw error
    }
  }
  if (!host.active()) throw new Error('Disconnected')
  const runs = (c.receipts ?? []).filter(r => r.state === 'pending' && r.runId).slice(-20).map(r => {
    const run = settings.workflow?.workflows.find(w => w.id === r.route)?.runs.find(run => run.id === r.runId)
    return { id: r.runId!, status: run?.status ?? 'unknown' }
  })
  return { status: 'options', libraries, workflows, policy: c.policy ?? empty(), preview, runs,
    citations: c.policy?.knowledge && c.evidence?.revision === c.policy.revision ? c.evidence?.citations ?? [] : [],
    pending: c.receipts?.filter(r => r.state === 'pending').length ?? 0 }
}

// Reserve every slash message, including ordinary chat, before any async dispatch. A replay after a policy change cannot take a second route.
export async function routeIm(c: PersonalImConnection, messageId: string, text: string, host: Host): Promise<boolean> {
  const source = text.trim()
  if (!source.startsWith('/')) return false
  const key = createHash('sha256').update(JSON.stringify([c.id, c.ownerId, c.delivery!.chatId, messageId])).digest('hex')
  const receipts = c.receipts ??= []
  if (receipts.some(r => r.key === key)) return true
  const policy = c.policy
  const word = source.split(/\s/,1)[0]
  const arg = source.slice(word.length).trim()
  const knowledge = word === '/资料'
  const command = policy?.commands && !knowledge ? policy.bindings.find(b => b.command === word) : undefined
  const chat = !knowledge && !policy?.commands
  const record: z.infer<typeof imReceiptSchema> = { key, route: chat ? 'chat' : knowledge ? 'knowledge' : command?.id ?? 'help',
    version: command?.digest ?? '', state: chat ? 'chat' : 'pending', ...(command ? { runId: randomUUID() } : {}) }
  receipts.push(record)
  await host.save()
  if (!host.active()) return true
  if (chat) return false
  const current = () => host.active() && c.policy === policy
  const authorized = async () => {
    if (!current()) return false
    const check = await host.api<{ active: boolean }>('/check', { senderId: c.ownerId })
    return check.active && current() && (!command || eligible(await host.settings()).some(w => w.id === command.id && w.digest === command.digest)) && current()
  }
  let response: string
  let failed = false
  if (!current()) return true
  try {
    if (knowledge) {
      const mountIds = policy?.allowed.filter(id => policy.selected.includes(id)) ?? []
      if (!policy?.knowledge || !mountIds.length) response = '此连接没有获准的资料。'
      else if (!arg || arg.length > 512) response = '用法：/资料 问题（最多 512 字符）'
      else {
        const answer = await host.api<{ text: string; citations: ImOptions['citations'] }>('/knowledge', { senderId: c.ownerId, mountIds, query: arg })
        response = answer.text
        if (current() && policy.revision) c.evidence = { revision: policy.revision, query: arg, citations: answer.citations }
      }
    } else if (command) {
      if (!host.runtime) throw new Error('Offline')
      const result = await host.runtime.runImWorkflow({ ...command, runId: record.runId }, arg, authorized)
      response = result.output
    } else response = '可用命令：' + (policy?.bindings.map(b => b.command).join('、') || '无')
  } catch {
    failed = true
    response = '未能确认执行结果，请在 Kun 检查参数、授权和运行记录；不会自动重试。'
  }
  if (!(failed ? current() && (await host.api<{ active: boolean }>('/check', { senderId: c.ownerId })).active : await authorized())) { record.state = 'blocked'; await host.save(); return true }
  if (!current()) return true
  if (c.provider === 'weixin') await host.send(response || '执行完成，无文本输出。', current)
  else await host.send(response || '执行完成，无文本输出。')
  if (!failed) record.state = 'sent'
  await host.save()
  return true
}
