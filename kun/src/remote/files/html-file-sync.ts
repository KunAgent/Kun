import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { relative, sep } from 'node:path'
import { HTML_FILE_MAX_OFFERS, validHtmlFilePath, type HtmlFileManifest, type HtmlFileOffer } from '@kun/remote-protocol'
import { projects } from './project-directory.js'
import { workSpaces } from '../work/spaces.js'
import { inside } from './project-content.js'
import { htmlFileManifest } from './html-file-manifest.js'
import type { ServerRuntime } from '../../server/routes/server-runtime.js'

type Target = { accountId: string; grantId: string }
type Entry = HtmlFileOffer & { savedAt?: number }
type Action = { action: 'prepare'; root: string; path: string }
  | { action: 'send'; root: string; path: string; version: string }
  | { action: 'status' | 'cancel'; offerId: string }
const kind = 'remote_html_file_sync' as const
const recordId = ({ accountId, grantId }: Target) => createHash('sha256').update(JSON.stringify([accountId, grantId])).digest('hex')

/** A durable mailbox scoped to the exact pairing, never to an absolute path or a transient fileRef. */
export class RemoteHtmlFileSync {
  constructor(private runtime: ServerRuntime) {}
  async describe({ projectId, relativePath }: { projectId: string; relativePath: string }) {
    const location = (await projects(this.runtime)).find(row => row.id === projectId)
      ?? (await workSpaces(this.runtime)).find(row => row.id === projectId)
    if (!location) throw Error('NOT_FOUND')
    return htmlFileManifest(this.runtime, projectId, location.path, relativePath)
  }
  private async selected(root: string, path: string): Promise<HtmlFileManifest> {
    const canonical = await realpath(root)
    const location = (await projects(this.runtime)).find(row => row.path === canonical)
      ?? (await workSpaces(this.runtime)).find(row => row.path === canonical)
    if (!location || !inside(canonical, await realpath(path))) throw Error('FILE_NOT_ALLOWED')
    // Resolve display-relative paths against the workspace's original path (which may itself be a symlink).
    const relativePath = relative(root, path).split(sep).join('/')
    if (!validHtmlFilePath(relativePath)) throw Error('FILE_NOT_ALLOWED')
    return htmlFileManifest(this.runtime, location.id, canonical, relativePath)
  }
  async list(target: Target): Promise<{ offers: HtmlFileOffer[] }> {
    const row = await this.runtime.rooms!.deps.store.get<Entry[]>(kind, recordId(target))
    return { offers: (row?.value ?? []).flatMap(({ savedAt, id, manifest }) => savedAt ? [] : [{ id, manifest }]) }
  }
  private mutate<T>(target: Target, apply: (items: Entry[]) => { next?: Entry[]; result: T }): Promise<T> {
    const rooms = this.runtime.rooms!, id = recordId(target)
    return rooms.exclusive(async () => {
      const row = await rooms.deps.store.get<Entry[]>(kind, id)
      const { next, result } = apply(row?.value ?? [])
      if (next) await rooms.deps.store.commit({ requestId: randomUUID(),
        checks: [{ kind, id, expectedRevision: row?.revision ?? null }], puts: [{ kind, id, value: next }] })
      return result
    })
  }
  acknowledge(target: Target, offerId: string, version: string) {
    return this.mutate(target, items => {
      const item = items.find(item => item.id === offerId && item.manifest.version === version)
      if (!item || item.savedAt) return { result: { saved: Boolean(item) } }
      return { next: items.map(row => row === item ? { ...row, savedAt: Date.now() } : row), result: { saved: true } }
    })
  }
  async desktop(target: Target, action: Action) {
    if (action.action === 'prepare' || action.action === 'send') {
      const manifest = await this.selected(action.root, action.path)
      const same = (item: Entry) => item.manifest.projectId === manifest.projectId && item.manifest.entry.path === manifest.entry.path
      if (action.action === 'prepare') {
        const row = await this.runtime.rooms!.deps.store.get<Entry[]>(kind, recordId(target))
        const entry = row?.value.find(item => same(item) && item.manifest.version === manifest.version)
        return { manifest, ...(entry && { offer: { offerId: entry.id, status: entry.savedAt ? 'saved' : 'pending' } }) }
      }
      if (manifest.version !== action.version) throw Error('FILE_CHANGED')
      if (manifest.missing.length) throw Error('HTML_RESOURCES_MISSING')
      return this.mutate(target, items => {
        const pending = items.find(item => same(item) && !item.savedAt && item.manifest.version === manifest.version)
        if (pending) return { result: { offerId: pending.id } }
        const next = items.filter(item => !same(item))
        if (next.filter(item => !item.savedAt).length >= HTML_FILE_MAX_OFFERS) throw Error('HTML_SYNC_QUEUE_FULL')
        const id = randomUUID()
        return { next: [...next.filter(item => !item.savedAt || item.savedAt >= Date.now() - 7 * 86400000).slice(-48), { id, manifest }],
          result: { offerId: id } }
      })
    }
    return this.mutate(target, items => {
      const item = items.find(row => row.id === action.offerId)
      if (!item) return { result: { status: 'cancelled' } }
      if (item.savedAt) return { result: { status: 'saved' } }
      return action.action === 'cancel' ? { next: items.filter(row => row !== item), result: { status: 'cancelled' } }
        : { result: { status: 'pending' } }
    })
  }
}
