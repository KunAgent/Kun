import { issueSummary } from '../../shared/orca-labels'
import { gt, valid } from 'semver'
import { z } from 'zod'
import type { OrcaContext, OrcaInstalled, OrcaResult, OrcaUpdate } from '../../shared/orca'
import { downloadOrcaRelease, fetchOrcaCatalog, display, type OrcaRelease } from './catalog'
import { analyzeOrcaListing } from './manifest'
import { inspectPackage, OrcaStore, readTree, type InstalledRecord, type PackageInfo } from './store'
import { OrcaBroker } from './broker'
import { importInstalledOrca, type OrcaImportHost } from './import-installed'
import { startOrcaWorker } from './worker'
import type { openOrcaPanel } from './panel'

export const requestSchema = z.union([
  z.strictObject({ op: z.literal('grants'), id: display, grants: z.array(display).max(64) }),
  z.strictObject({ op: z.enum(['list', 'catalog', 'import', 'importOrca']) }),
  z.strictObject({ op: z.enum(['install', 'enable', 'update', 'rollback', 'disable', 'uninstall']), id: display }),
  z.strictObject({ op: z.enum(['command', 'panel']), id: display, action: display }),
  z.strictObject({
    op: z.literal('context'),
    context: z.strictObject({ root: z.string().max(4096), agent: z.string().max(256), running: z.boolean() })
  })
])
export type OrcaHost = OrcaImportHost & {
  pick: () => Promise<string | undefined>
  approve: (
    op: 'install' | 'enable' | 'update' | 'rollback' | 'uninstall',
    item: OrcaInstalled,
    hash: string,
    source?: { directory?: string; commit?: string; previousVersion?: string; added?: string[] }
  ) => Promise<boolean>
  notify: (title: string, body: string) => boolean
  publish: (update: OrcaUpdate) => void
  panel: (opts: Omit<Parameters<typeof openOrcaPanel>[0], 'parent'>) => ReturnType<typeof openOrcaPanel>
}
type Entry = { row: InstalledRecord; info?: PackageInfo; broker?: OrcaBroker; error?: string }
function listing(entry: Entry): OrcaInstalled {
  const { row, info, error } = entry
  if (!info)
    return {
      id: row.id,
      tier: row.tier,
      name: row.id,
      description: '',
      version: '?',
      execution: 'data',
      capabilities: [],
      panels: [],
      commands: [],
      blocked: true,
      enabled: false,
      kinds: [],
      issues: [{ zh: '校验失败', en: 'Verification failed' }],
      error
    }
  return {
    ...info.listing,
    canRollback: !!row.previous,
    grants: info.listing.capabilities.filter((cap) => !row.grants || row.grants.includes(cap)),
    enabled: !!entry.broker,
    error
  }
}

export class OrcaService {
  private state: OrcaContext = { root: '', agent: '', running: false }
  private entries = new Map<string, Entry>()
  private catalog = new Map<string, OrcaRelease>()
  private ready = false
  private closed = false
  private tail = Promise.resolve()
  constructor(
    private store: OrcaStore,
    private host: OrcaHost
  ) {}
  private update(): OrcaUpdate {
    const value: OrcaUpdate = { theme: {}, status: [] }
    for (const { broker } of this.entries.values())
      if (broker) {
        Object.assign(value.theme, broker.info.theme)
        value.status.push(...broker.status.values())
      }
    return value
  }
  private publish() {
    if (!this.closed) this.host.publish(this.update())
  }
  private async restore() {
    const rows = await this.store.records()
    for (const row of rows) {
      const entry: Entry = { row }
      this.entries.set(row.id, entry)
      try {
        const files = await this.store.verify(row)
        entry.info = inspectPackage(files, row.tier, row.id)
        if (row.enabled && !entry.info.main && !entry.info.listing.blocked) await this.activate(entry)
      } catch (error) {
        entry.error = String(error).slice(0, 512)
      }
    }
    this.ready = true
    this.publish()
  }
  private async activate(entry: Entry) {
    const { row, info } = entry
    if (!info || info.listing.blocked || this.closed) throw Error('Unavailable Orca plugin')
    await this.store.verify(row)
    const capabilities = listing(entry).grants ?? []
    const broker = new OrcaBroker({ ...info, listing: { ...info.listing, capabilities } }, this.store.dataPath(row), {
      context: () => this.state,
      notify: this.host.notify,
      changed: () => this.publish()
    })
    await broker.load()
    if (this.closed) throw Error('Disposed')
    entry.broker = broker
    entry.error = undefined
    try {
      if (info.main) {
        broker.worker = await startOrcaWorker({
          root: this.store.root(row),
          main: info.main,
          id: row.id,
          capabilities,
          supportedMethods: broker.methods(),
          request: (method, args) => broker.request(method, args),
          onExit: (reason) => {
            if (entry.broker === broker) {
              entry.broker = undefined
              entry.error = reason ?? 'Worker stopped'
              void broker.stop()
              this.publish()
            }
          }
        })
      }
      if (this.closed || entry.broker !== broker) throw Error('Orca host closed')
    } catch (error) {
      entry.broker = undefined
      entry.error = String(error).slice(0, 512)
      await broker.stop()
      this.publish()
      throw error
    }
  }
  private async stop(entry: Entry) {
    const broker = entry.broker
    entry.broker = undefined
    try {
      await broker?.stop()
    } finally {
      this.publish()
    }
  }
  private rows() {
    return Array.from(this.entries.values(), (e) => e.row)
  }
  private async install(id?: string) {
    const release = id ? this.catalog.get(id) : undefined
    if (id && !release) throw Error('Refresh the Orca catalog first')
    const path = release ? undefined : await this.host.pick()
    if (!release && !path) return false
    const files = release ? await downloadOrcaRelease(release) : await readTree(path!, true)
    const info = inspectPackage(files, release?.tier ?? 'local', release?.id)
    const item = info.listing
    if (release && (release.version !== item.version || release.execution !== item.execution))
      throw Error('Orca release metadata mismatch')
    if (
      release?.capabilities &&
      release.capabilities.slice().sort().join(',') !== item.capabilities.slice().sort().join(',')
    )
      throw Error('Orca release permissions mismatch')
    if (item.blocked) throw Error(issueSummary(item.issues) || 'No compatible contributions / 无可用贡献')
    if (this.entries.has(item.id)) throw Error('Already installed / 同名插件已安装，请先卸载')
    if (!(await this.host.approve('install', item, info.hash, { directory: path, commit: release?.commit }))) return false
    await this.installSnapshot(info, files, release)
    return true
  }
  private async installSnapshot(info: PackageInfo, files: Map<string, Buffer>, release?: OrcaRelease) {
    if (this.closed) throw Error('Disposed')
    const item = info.listing
    const row = {
      id: item.id,
      tier: item.tier,
      hash: info.hash,
      enabled: false,
      sourcePath: release ? (release.sourcePath ?? '') : undefined
    }
    await this.store.publish(row, files)
    await this.store.save([...this.rows(), row])
    this.entries.set(item.id, { row, info })
  }
  private candidate(entry: Entry) {
    const { row, info } = entry
    const release = this.catalog.get(row.id)
    if (
      !info ||
      !release ||
      release.blocked ||
      release.tier !== row.tier ||
      (release.sourcePath ?? '') !== row.sourcePath ||
      !valid(release.version) ||
      !valid(info.listing.version) ||
      !gt(release.version, info.listing.version) ||
      release.contentHash === row.hash
    )
      return
    return release
  }
  private async switchVersion(entry: Entry, op: 'update' | 'rollback', result: OrcaResult) {
    const { row, info } = entry
    if (!info || entry.broker || row.enabled || row.tier === 'local' || row.sourcePath === undefined)
      throw Error('Disable a verified market plugin first')
    const release = op === 'update' ? this.candidate(entry) : undefined
    const hash = op === 'rollback' ? row.previous : release?.contentHash
    if (!hash || hash === row.hash) throw Error('No eligible Orca version')
    await this.store.verify(row)
    const target: InstalledRecord = { ...row, hash, previous: row.hash, enabled: false, grants: [] }
    const files = release ? await downloadOrcaRelease(release) : await this.store.verify(target)
    const next = inspectPackage(files, row.tier, row.id)
    const item = next.listing
    if (
      next.hash !== hash ||
      item.blocked ||
      (release &&
        (release.version !== item.version ||
          release.execution !== item.execution ||
          (release.capabilities &&
            [...release.capabilities].sort().join(',') !== [...item.capabilities].sort().join(','))))
    )
      throw Error('Invalid Orca version')
    const added = item.capabilities.filter((c) => !info.listing.capabilities.includes(c))
    if (
      !(await this.host.approve(op, item, hash, {
        previousVersion: info.listing.version, added, commit: release?.commit
      }))
    ) {
      result.cancelled = true
      return
    }
    if (this.closed) throw Error('Disposed')
    if (release) await this.store.publish(target, files)
    await this.store.verify(target)
    await this.store.save(this.rows().map((r) => (r === row ? target : r)))
    this.entries.set(row.id, { row: target, info: next })
    if (row.previous && row.previous !== hash)
      await this.store.remove({ ...row, hash: row.previous }).catch(() => {
        result.warnings = ['Old package cleanup failed']
      })
  }
  async dispose() {
    this.closed = true
    await this.tail
    await Promise.all([...this.entries.values()].map((e) => this.stop(e)))
  }
  handle(input: unknown): Promise<OrcaResult> {
    const task = this.tail.then(() => this.perform(input))
    this.tail = task.then(
      () => {},
      () => {}
    )
    return task
  }
  private async perform(input: unknown): Promise<OrcaResult> {
    const req = requestSchema.parse(input)
    if (this.closed) throw Error('Orca service closed')
    if (!this.ready) await this.restore()
    const result: OrcaResult = { installed: [] }
    if (req.op === 'context') {
      const old = this.state
      this.state = req.context
      for (const entry of this.entries.values()) entry.broker?.events(old, this.state)
      return { ...result, update: this.update() }
    }
    if (req.op === 'catalog') {
      const { releases, warnings } = await fetchOrcaCatalog()
      this.catalog.clear()
      result.catalog = releases.map((release) => {
        const item = analyzeOrcaListing(release)
        this.catalog.set(item.id, item)
        return item
      })
      result.warnings = warnings
    } else if (req.op === 'importOrca') {
      await importInstalledOrca(this.host, new Set(this.entries.keys()), (info, files) => this.installSnapshot(info, files), result)
    } else if (req.op === 'install' || req.op === 'import') {
      result.cancelled = !(await this.install(req.op === 'install' ? req.id : undefined))
    } else if ('id' in req) {
      const entry = this.entries.get(req.id)
      if (!entry) throw Error('Unknown Orca plugin')
      const { row, info, broker } = entry
      if (req.op === 'update' || req.op === 'rollback') await this.switchVersion(entry, req.op, result)
      else if (req.op === 'uninstall') {
        if (!(await this.host.approve('uninstall', listing(entry), row.hash))) result.cancelled = true
        else {
          await this.stop(entry)
          await this.store.save(this.rows().filter((r) => r !== row))
          this.entries.delete(row.id)
          if (row.previous)
            await this.store.remove({ ...row, hash: row.previous }).catch(() => {
              result.warnings = ['Backup cleanup failed']
            })
          await this.store.remove(row).catch(() => {
            result.warnings = ['Package cleanup failed / 清理插件目录失败']
          })
        }
      } else if (req.op === 'disable') {
        try {
          await this.store.save(this.rows().map((r) => (r === row ? { ...row, enabled: false } : r)))
        } catch {
          throw Error('禁用未保存，插件状态未变 / Disable failed; plugin state unchanged')
        }
        row.enabled = false
        await this.stop(entry)
      } else if (!info || info.listing.blocked) throw Error('Blocked Orca plugin')
      else if (req.op === 'grants') {
        if (broker || row.enabled) throw Error('Disable plugin before changing permissions')
        const grants = [...new Set(req.grants)]
        if (grants.some((cap) => !info.listing.capabilities.includes(cap))) throw Error('Undeclared Orca permission')
        await this.store.save(this.rows().map((r) => (r === row ? { ...row, grants } : r)))
        row.grants = grants
      } else if (req.op === 'enable') {
        if (!broker) {
          if (!(await this.host.approve('enable', listing(entry), row.hash))) result.cancelled = true
          else {
            await this.activate(entry)
            // Node trust is deliberately session-only. Last enabled theme wins per surface.
            row.enabled = !info.main
            this.entries.delete(row.id)
            this.entries.set(row.id, entry)
            try {
              await this.store.save(this.rows())
            } catch (error) {
              row.enabled = false
              await this.stop(entry)
              throw error
            }
            this.publish()
          }
        }
      } else if (!broker) throw Error('Orca plugin disabled')
      else if (req.op === 'panel') {
        const panel = info.listing.panels.find((p) => p.id === req.action)
        const entryPath = info.contributes.panels?.find((p) => p.id === req.action)?.entry
        if (!panel || typeof entryPath !== 'string') throw Error('Unknown panel')
        const files = await this.store.verify(row)
        broker.panels.get(panel.id)?.close()
        const opened = await this.host.panel({
          id: panel.id,
          title: `${info.listing.name} · ${panel.title}`,
          entry: entryPath,
          files,
          supportedMethods: broker.methods(true),
          request: (method, args) => broker.request(method, args, panel.id),
          onClose: () => broker.closePanel(panel.id)
        })
        if (this.closed || entry.broker !== broker) opened.close()
        else broker.panels.set(panel.id, opened)
      } else if (req.op === 'command') {
        const command = info.contributes.commands?.find((c) => c.id === req.action)
        if (!command || !info.listing.commands.some((c) => c.id === req.action)) throw Error('Unknown command')
        if (command.when === 'workspace' && !this.state.root) throw Error('Open a workspace first')
        if (typeof command.action === 'string') result.action = command.action
        else if (broker.worker) await broker.worker.command(req.action)
        else throw Error('Missing Orca worker')
      }
    }
    result.installed = Array.from(this.entries.values(), (e) => ({
      ...listing(e),
      updateVersion: this.candidate(e)?.version
    }))
    return result
  }
}
