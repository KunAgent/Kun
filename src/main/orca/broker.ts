import { basename } from 'node:path'
import { lstat, open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { OrcaContext, OrcaUpdate } from '../../shared/orca'
import { atomicWriteFile } from '../atomic-json-file'
import type { PackageInfo } from './store'
import type { startOrcaWorker } from './worker'
import type { openOrcaPanel } from './panel'
import { display } from './catalog'
import { checkSettingValue } from './manifest'

const keySchema = display.refine((key) => !['__proto__', 'prototype', 'constructor'].includes(key))
const storageSchema = z.object({
  storage: z.record(keySchema, z.unknown()),
  settings: z.record(keySchema, z.unknown())
})
const requirements: Record<string, string> = {
  'workspace.readContext': 'workspace:read',
  'workspace.list': 'workspace:read',
  'project.list': 'workspace:read',
  'agent.listSessions': 'agent:read',
  'agents.list': 'agent:read',
  'notifications.show': 'notifications:show',
  'storage.get': 'storage:own',
  'storage.set': 'storage:own',
  'storage.delete': 'storage:own',
  'storage.keys': 'storage:own',
  'settings.get': 'settings:own',
  'settings.set': 'settings:own'
}
const maxState = 1024 * 1024
function snapshot(context: OrcaContext) {
  const workspaceId = context.root ? createHash('sha256').update(context.root).digest('hex').slice(0, 24) : null
  const workspace = workspaceId
    ? { id: workspaceId, name: basename(context.root), path: context.root, root: context.root, kind: 'folder' }
    : null
  const agent = context.agent
    ? {
        id: context.agent,
        sessionId: context.agent,
        agentId: context.agent,
        status: context.running ? 'running' : 'idle'
      }
    : null
  return { workspaceId, workspace, agent }
}
export type BrokerHost = {
  context: () => OrcaContext
  notify: (title: string, body: string) => boolean
  changed: () => void
}
export class OrcaBroker {
  worker?: Awaited<ReturnType<typeof startOrcaWorker>>
  readonly panels = new Map<string, Awaited<ReturnType<typeof openOrcaPanel>>>()
  readonly status = new Map<string, OrcaUpdate['status'][number]>()
  private subscriptions = new Map<string, Set<string>>()
  private active = true
  private state: z.infer<typeof storageSchema> = { storage: {}, settings: {} }
  private pending = Promise.resolve()
  private lastNotice = 0
  constructor(
    readonly info: PackageInfo,
    private file: string,
    private host: BrokerHost
  ) {}
  async load() {
    try {
      const stat = await lstat(this.file)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxState) throw Error('Invalid Orca storage file')
      const file = await open(this.file, 'r')
      try {
        const actual = await file.stat()
        if (actual.dev !== stat.dev || actual.ino !== stat.ino) throw Error('Orca storage changed')
        const bytes = Buffer.alloc(stat.size + 1)
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
        if (bytesRead !== stat.size) throw Error('Orca storage changed')
        this.state = storageSchema.parse(JSON.parse(bytes.toString('utf8', 0, bytesRead)))
      } finally {
        await file.close()
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    for (const [key, value] of Object.entries(this.state.settings)) {
      const setting = this.info.contributes.settings?.find((row) => row.key === key)
      if (!setting) throw Error('Unknown persisted Orca setting')
      checkSettingValue(setting, value)
    }
    for (const definition of this.info.contributes.statusBarItems ?? []) this.setStatus(definition)
  }
  private setStatus(p: Record<string, unknown>) {
    const id = display.parse(p.id)
    const definition = this.info.contributes.statusBarItems?.find((item) => item.id === id)
    if (!definition) throw Error('Unknown status item')
    const command = this.info.listing.commands.find((c) => c.id === definition.command)?.id
    const text = p.text ?? this.status.get(id)?.text ?? definition.text
    if (p.visible === false || p.hidden === true || !text) this.status.delete(id)
    else this.status.set(id, { id: this.info.listing.id, text: display.parse(text).slice(0, 64), command })
  }
  closePanel(id: string) {
    this.subscriptions.delete(id)
    this.panels.delete(id)
  }
  private has(cap: string) {
    return this.info.listing.capabilities.includes(cap)
  }
  methods(panel = false) {
    const allowed = Object.keys(requirements).filter((m) => this.has(requirements[m]))
    if (panel) {
      if (this.worker) allowed.push('plugin.request')
      if (this.has('agent:read') || this.has('workspace:read')) allowed.push('events.subscribe')
    } else if (this.info.contributes.statusBarItems?.length) allowed.push('statusBar.update')
    return allowed
  }
  private context() {
    const { workspaceId, workspace, agent } = snapshot(this.host.context())
    return {
      workspaceId,
      workspace,
      worktreeId: workspaceId,
      worktree: workspace,
      project: workspace,
      agent: this.has('agent:read') ? agent : null
    }
  }
  events(before: OrcaContext, after: OrcaContext) {
    if (!this.active) return
    const emit = (event: string, payload: unknown) => {
      if (this.info.contributes.events?.some((row) => row.on === event)) this.worker?.event(event, payload)
      for (const [id, panel] of this.panels)
        if (this.subscriptions.get(id)?.has(event)) panel.post({ kind: 'event', event, payload })
    }
    if (before.root !== after.root && this.has('workspace:read')) emit('workspace.changed', { context: this.context() })
    if (
      this.has('agent:read') &&
      (before.agent !== after.agent ||
        before.running !== after.running ||
        (this.has('workspace:read') && before.root !== after.root))
    ) {
      const { agent, workspaceId } = snapshot(after)
      emit('agent.status.changed', { ...agent, workspaceId: this.has('workspace:read') ? workspaceId : null })
    }
  }
  async stop() {
    this.active = false
    const closing = Array.from(this.panels.values(), async (panel) => panel.close())
    this.panels.clear()
    this.subscriptions.clear()
    this.status.clear()
    const results = await Promise.allSettled([...closing, (async () => this.worker?.stop())(), this.pending])
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }
  private async data(method: string, p: Record<string, unknown>) {
    const area = method.startsWith('settings.') ? 'settings' : 'storage'
    const defs = this.info.contributes.settings ?? []
    if (method === 'settings.get')
      return {
        settings: {
          ...Object.fromEntries(defs.map((row) => [keySchema.parse(row.key), row.default])),
          ...this.state.settings
        }
      }
    if (method === 'storage.keys') return { keys: Object.keys(this.state.storage) }
    const key = keySchema.parse(p.key)
    if (method === 'storage.get')
      return { value: Object.hasOwn(this.state.storage, key) ? this.state.storage[key] : null }
    if (method === 'settings.set') {
      const setting = defs.find((row) => row.key === key)
      if (!setting) throw Error('Unknown Orca setting')
      checkSettingValue(setting, p.value)
    }
    const next = { ...this.state, [area]: { ...this.state[area] } }
    if (method === 'storage.delete') delete next[area][key]
    else {
      if (p.value === undefined) throw Error('Missing value')
      next[area][key] = p.value
    }
    const text = JSON.stringify(next)
    if (Buffer.byteLength(text) > maxState) throw Error('Orca storage quota exceeded')
    await atomicWriteFile(this.file, text, {
      beforeCommit: () => {
        if (!this.active) throw Error('Disabled')
      }
    })
    this.state = next
    this.worker?.event('data.changed', { area, key })
    for (const panel of this.panels.values()) panel.post({ kind: 'changed', area, key })
    return {}
  }
  async request(method: string, args: unknown[], panelId?: string): Promise<unknown> {
    if (!this.active) throw Error('Orca plugin disabled')
    if (method === 'log') return
    const p = z.record(z.string(), z.unknown()).parse(args[0] ?? {})
    if (method === 'plugin.request' && panelId && this.worker) return { output: await this.worker.message(panelId, p) }
    if (method === 'panel.post' && !panelId) {
      for (const target of this.panels.values()) target.post(p)
      return
    }
    if (method === 'events.subscribe' && panelId) {
      if (
        !(
          (p.event === 'workspace.changed' && this.has('workspace:read')) ||
          (p.event === 'agent.status.changed' && this.has('agent:read'))
        )
      )
        throw Error('Event not granted')
      const names = this.subscriptions.get(panelId) ?? new Set<string>()
      this.subscriptions.set(panelId, names.add(p.event))
      return {}
    }
    if (method === 'statusBar.update' && !panelId) {
      this.setStatus(p)
      this.host.changed()
      return {}
    }
    if (!Object.hasOwn(requirements, method) || !this.has(requirements[method])) throw Error(`Not granted: ${method}`)
    if (method === 'workspace.readContext') return this.context()
    if (method === 'workspace.list' || method === 'project.list') {
      const { workspace } = this.context()
      return { [method === 'workspace.list' ? 'workspaces' : 'projects']: workspace ? [workspace] : [] }
    }
    if (method === 'agent.listSessions' || method === 'agents.list') {
      const { agent, workspaceId } = snapshot(this.host.context())
      const visible = agent && (!p.workspaceId || (this.has('workspace:read') && p.workspaceId === workspaceId))
      return {
        [method === 'agents.list' ? 'agents' : 'sessions']: visible
          ? [{ ...agent, workspaceId: this.has('workspace:read') ? workspaceId : null }]
          : []
      }
    }
    if (method === 'notifications.show') {
      if (Date.now() - this.lastNotice < 1500) throw Error('Too many notifications')
      this.lastNotice = Date.now()
      return {
        delivered: this.host.notify(
          `${this.info.listing.id}: ${display.parse(p.title)}`,
          z
            .string()
            .max(1000)
            .parse(p.body ?? '')
        )
      }
    }
    const task = this.pending.then(() => this.data(method, p))
    this.pending = task.then(
      () => {},
      () => {}
    )
    return task
  }
}
