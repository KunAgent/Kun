import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { RemoteHtmlFileSync } from './html-file-sync.js'
import { registerRemoteRoutes } from '../routes.js'
import { remoteFixture } from '../testing/runtime.test-support.js'

async function fixture() {
  const f = await remoteFixture()
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'kun-html-sync-')))
  const page = join(workspace, 'index.htm')
  try {
    await f.h.threads.create({ workspace, title: 'Project', model: 'fake', agentSurface: 'code', workspaceMode: 'code', mode: 'agent' })
    await mkdir(join(workspace, 'css'))
    await mkdir(join(workspace, 'img'))
    await writeFile(page, '<link rel="stylesheet" href="css/main.css"><img src="img/logo.png"><img src="https://example.invalid/no.png">')
    await writeFile(join(workspace, 'css', 'main.css'), '@import "more.css"; body { background-image: url(../img/logo.png) }')
    await writeFile(join(workspace, 'css', 'more.css'), 'body { color: navy }')
    await writeFile(join(workspace, 'img', 'logo.png'), Uint8Array.of(137, 80, 78, 71))
    registerRemoteRoutes(f.router, f.runtime)
  } catch (error) {
    await f.close()
    await rm(workspace, { recursive: true, force: true })
    throw error
  }
  const selection = { root: workspace, path: page }
  const desktop = { accountId: 'owner', grantId: 'phone-a-grant' }
  return { ...f, workspace, page, selection, desktop, mail: new RemoteHtmlFileSync(f.runtime), close: async () => {
    await f.close()
    await rm(workspace, { recursive: true, force: true })
  } }
}

describe('HTML file sync across the runtime boundary', () => {
  it('prepares the exact local dependencies with no public URL and resolves each verified MIME type', async () => {
    const f = await fixture()
    try {
      const selection = await f.mail.desktop(f.desktop, { action: 'prepare', ...f.selection })
      expect(selection).toHaveProperty('manifest')
      if (!('manifest' in selection)) throw Error('missing manifest')
      const { manifest } = selection
      expect(manifest.entry).toMatchObject({ mimeType: 'text/html', path: 'index.htm' })
      expect(manifest.resources.map(row => [row.path, row.mimeType])).toEqual([
        ['css/main.css', 'text/css'], ['css/more.css', 'text/css'], ['img/logo.png', 'image/png']
      ])
      expect(manifest.missing).toEqual([])
      expect(JSON.stringify(manifest)).not.toContain(f.workspace)
      const scope = { accountId: 'owner', deviceId: 'phone-a', authorizationId: 'connection' }
      for (const member of [manifest.entry, ...manifest.resources]) {
        const { file } = await f.facade.projectFiles.resolve(scope, { projectId: manifest.projectId, relativePath: member.path })
        expect(file).toMatchObject({ revision: member.revision, mimeType: member.mimeType, size: member.size })
      }
      await writeFile(join(f.workspace, 'css', 'more.css'), 'body { color: gold }')
      await expect(f.mail.desktop(f.desktop, { action: 'send', ...f.selection, version: manifest.version })).rejects.toThrow('FILE_CHANGED')
    } finally { await f.close() }
  })

  it('queues durably for only the selected grant, and reports saved only after a matching ACK', async () => {
    const f = await fixture()
    try {
      const route = f.router.match('POST', '/v1/remote/html-file-sync/desktop')!
      const call = async (command: unknown, authenticated = true) => {
        const response = await route.handler(new Request('http://local/v1/remote/html-file-sync/desktop', {
          method: 'POST', headers: authenticated ? { Authorization: 'Bearer token' } : {},
          body: JSON.stringify({ target: f.desktop, command })
        }), { params: route.params })
        return response instanceof Response ? { status: response.status, body: await response.json() }
          : { status: response.status, body: JSON.parse(response.body) }
      }
      const prepare = { action: 'prepare', ...f.selection }
      expect((await call(prepare, false)).status).toBe(401)
      const planned = await call(prepare)
      expect(planned.status).toBe(200)
      const manifest = planned.body.manifest
      const send = { action: 'send', ...f.selection, version: manifest.version }
      const { body: { offerId } } = await call(send)
      expect(offerId).toEqual(expect.any(String))
      expect((await call(send)).body.offerId).toBe(offerId)
      expect((await call(prepare)).body.offer).toEqual({ offerId, status: 'pending' })
      expect((await call({ action: 'status', offerId })).body.status).toBe('pending')

      const invoke = (method: string, params: object, grant = f.desktop.grantId, phone = 'phone-a') => f.facade.execute({
        ...f.envelope(method, params, undefined, phone), fileSyncGrantId: grant
      })
      await expect(f.facade.execute(f.envelope('file.sync.list', {}))).rejects.toThrow('AUTHORIZATION_REQUIRED')
      expect(await invoke('file.sync.list', {}, 'phone-b-grant', 'phone-b')).toEqual({ offers: [] })
      expect(await invoke('file.sync.list', {})).toEqual({ offers: [{ id: offerId, manifest }] })
      const ack = { offerId, version: manifest.version }
      expect(await invoke('file.sync.ack', ack, 'phone-b-grant', 'phone-b')).toMatchObject({ receipt: { result: { saved: false } } })
      expect(await invoke('file.sync.ack', { ...ack, version: '0'.repeat(64) })).toMatchObject({ receipt: { result: { saved: false } } })
      expect((await call({ action: 'status', offerId })).body.status).toBe('pending')
      expect(await invoke('file.sync.ack', ack)).toMatchObject({ receipt: { result: { saved: true } } })
      expect((await call({ action: 'status', offerId })).body.status).toBe('saved')
      expect(await invoke('file.sync.list', {})).toEqual({ offers: [] })
      expect((await call(prepare)).body.offer).toEqual({ offerId, status: 'saved' })
      const resent = (await call(send)).body.offerId
      expect(resent).not.toBe(offerId)
      expect((await call({ action: 'cancel', offerId: resent })).body.status).toBe('cancelled')
      expect(await invoke('file.sync.list', {})).toEqual({ offers: [] })
      expect(await invoke('file.sync.ack', { ...ack, offerId: resent })).toMatchObject({ receipt: { result: { saved: false } } })
    } finally { await f.close() }
  })

  it('does not package out-of-workspace files or silently queue a partial copy', async () => {
    const f = await fixture()
    try {
      const outside = join(f.root, 'private.css')
      await writeFile(outside, 'body { color: red }')
      await symlink(outside, join(f.workspace, 'outside.css'))
      await writeFile(f.page, '<link rel="stylesheet" href="outside.css">')
      const result = await f.mail.desktop(f.desktop, { action: 'prepare', ...f.selection })
      if (!('manifest' in result)) throw Error('missing manifest')
      expect(result.manifest.missing).toEqual(['outside.css'])
      expect(result.manifest.resources).toEqual([])
      await expect(f.mail.desktop(f.desktop, { action: 'send', ...f.selection, version: result.manifest.version })).rejects.toThrow('HTML_RESOURCES_MISSING')
      await expect(f.mail.desktop(f.desktop, { action: 'prepare', root: f.workspace, path: outside })).rejects.toThrow('FILE_NOT_ALLOWED')
      expect(await f.mail.list(f.desktop)).toEqual({ offers: [] })
    } finally { await f.close() }
  })
})
