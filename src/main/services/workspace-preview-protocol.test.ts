import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  KUN_WORKSPACE_PREVIEW_SCHEME,
  WorkspacePreviewProtocolRegistry,
  parseWorkspaceByteRange,
  parseWorkspacePreviewUrl,
  sanitizeStaticHtml
} from './workspace-preview-protocol'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function createTemporaryDirectory(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix))
  temporaryDirectories.push(path)
  return path
}

function createSender(id = 42): EventEmitter & { id: number } {
  return Object.assign(new EventEmitter(), { id })
}

describe('workspace preview protocol', () => {
  it('creates opaque leases and serves byte ranges', async () => {
    const workspaceRoot = await createTemporaryDirectory('kun-workspace-preview-')
    await writeFile(join(workspaceRoot, 'clip.mp4'), Buffer.from('0123456789'))
    let handler: ((request: Request) => Promise<Response>) | undefined
    const protocol = {
      unhandle: vi.fn(),
      handle: vi.fn((_scheme: string, next: (request: Request) => Promise<Response>) => {
        handler = next
      })
    }
    const registry = new WorkspacePreviewProtocolRegistry({
      randomToken: () => 'abcdefghijklmnopqrstuvwxyzABCDEFGH123456789'
    })
    registry.register(protocol as never)

    const lease = await registry.createLease(
      createSender() as never,
      { workspaceRoot, path: 'clip.mp4' }
    )
    expect(lease).toEqual(expect.objectContaining({
      ok: true,
      url: expect.stringMatching(/^kun-workspace-preview:\/\/lease\//),
      mimeType: 'video/mp4'
    }))
    if (!lease.ok || !handler) return

    const response = await handler(new Request(lease.url, { headers: { Range: 'bytes=2-5' } }))
    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe('2345')
  })

  it('blocks symlink escapes and releases leases when the sender is destroyed', async () => {
    const workspaceRoot = await createTemporaryDirectory('kun-workspace-preview-root-')
    const outsideRoot = await createTemporaryDirectory('kun-workspace-preview-outside-')
    await writeFile(join(outsideRoot, 'outside.mp3'), 'secret')
    await symlink(join(outsideRoot, 'outside.mp3'), join(workspaceRoot, 'outside.mp3'))
    const registry = new WorkspacePreviewProtocolRegistry()
    const sender = createSender()

    const escaped = await registry.createLease(sender as never, {
      workspaceRoot,
      path: 'outside.mp3'
    })
    expect(escaped).toEqual(expect.objectContaining({ ok: false }))

    await writeFile(join(workspaceRoot, 'inside.mp3'), 'audio')
    const valid = await registry.createLease(sender as never, {
      workspaceRoot,
      path: 'inside.mp3'
    })
    expect(valid.ok).toBe(true)
    if (!valid.ok) return
    sender.emit('destroyed')
    expect(registry.release(sender.id, valid.leaseId)).toEqual({
      ok: false,
      message: 'Preview resource lease is unavailable.'
    })
  })

  it('sanitizes active HTML and rejects malformed URLs and ranges', () => {
    expect(sanitizeStaticHtml(
      '<button onclick="alert(1)">x</button><script>alert(2)</script><a href="javascript:alert(3)">a</a>'
    )).toBe('<button>x</button><a>a</a>')
    expect(() => parseWorkspacePreviewUrl(`${KUN_WORKSPACE_PREVIEW_SCHEME}://other/token/file.png`))
      .toThrow()
    expect(parseWorkspaceByteRange('bytes=-4', 10)).toEqual({ start: 6, end: 9, length: 4 })
    expect(() => parseWorkspaceByteRange('bytes=20-30', 10)).toThrow()
  })

  it('keeps HTML static by default and blocks sibling JS files without allowScripts', async () => {
    const workspaceRoot = await createTemporaryDirectory('kun-workspace-preview-static-')
    const html = '<!doctype html><html><body><button onclick="run()">Go</button><script>window.x=1</script></body></html>'
    await writeFile(join(workspaceRoot, 'index.html'), html)
    await writeFile(join(workspaceRoot, 'app.js'), 'console.log(1)')
    let handler: ((request: Request) => Promise<Response>) | undefined
    const protocol = {
      unhandle: vi.fn(),
      handle: vi.fn((_scheme: string, next: (request: Request) => Promise<Response>) => {
        handler = next
      })
    }
    const registry = new WorkspacePreviewProtocolRegistry({
      randomToken: () => 'staticTokenABCDEFGHIJKLMNOPQRSTUVWXYZ12345'
    })
    registry.register(protocol as never)

    const lease = await registry.createLease(createSender() as never, {
      workspaceRoot,
      path: 'index.html'
    })
    expect(lease).toEqual(expect.objectContaining({ ok: true, scriptsAllowed: false }))
    if (!lease.ok || !handler) return

    const htmlRes = await handler(new Request(lease.url))
    expect(htmlRes.status).toBe(200)
    expect(await htmlRes.text()).not.toContain('<script>')
    expect(htmlRes.headers.get('content-security-policy')).toContain("script-src 'none'")
    expect(htmlRes.headers.get('permissions-policy')).toContain('camera=()')

    const jsUrl = lease.url.replace(/index\.html$/, 'app.js')
    const jsRes = await handler(new Request(jsUrl))
    expect(jsRes.status).toBe(404)
  })

  it('allows inline and same-directory classic JS for interactive HTML leases while enforcing boundaries', async () => {
    const workspaceRoot = await createTemporaryDirectory('kun-workspace-preview-interactive-')
    await mkdir(join(workspaceRoot, 'demo', 'lib'), { recursive: true })
    await writeFile(join(workspaceRoot, 'parent.js'), 'window.parentLeak = true')
    await writeFile(join(workspaceRoot, 'other.html'), '<h1>Other</h1>')
    await writeFile(join(workspaceRoot, 'demo', 'anim.html'), '<!doctype html><svg id="s"></svg><script>requestAnimationFrame(()=>{})</script><script src="./app.js"></script>')
    await writeFile(join(workspaceRoot, 'demo', 'app.js'), 'window.started = true')
    await writeFile(join(workspaceRoot, 'demo', 'lib', 'helper.js'), 'window.helper = true')
    await symlink(join(workspaceRoot, 'parent.js'), join(workspaceRoot, 'demo', 'escape.js'))

    let handler: ((request: Request) => Promise<Response>) | undefined
    const protocol = {
      unhandle: vi.fn(),
      handle: vi.fn((_scheme: string, next: (request: Request) => Promise<Response>) => {
        handler = next
      })
    }
    let tokenCounter = 0
    const registry = new WorkspacePreviewProtocolRegistry({
      randomToken: () => `interactiveTokenABCDEFGHIJKLMNOPQRSTUVWXYZ${String(++tokenCounter).padStart(2, '0')}`
    })
    registry.register(protocol as never)

    // JS cannot be opened directly as a lease entry even with allowScripts.
    const directJs = await registry.createLease(createSender() as never, {
      workspaceRoot,
      path: 'demo/app.js',
      allowScripts: true
    })
    expect(directJs.ok).toBe(false)

    // Non-HTML entries never report scriptsAllowed.
    await writeFile(join(workspaceRoot, 'clip.mp4'), Buffer.from('0123'))
    const mediaLease = await registry.createLease(createSender() as never, {
      workspaceRoot,
      path: 'clip.mp4',
      allowScripts: true
    })
    expect(mediaLease).toEqual(expect.objectContaining({ ok: true, scriptsAllowed: false }))

    const lease = await registry.createLease(createSender() as never, {
      workspaceRoot,
      path: 'demo/anim.html',
      allowScripts: true
    })
    expect(lease).toEqual(expect.objectContaining({ ok: true, scriptsAllowed: true }))
    if (!lease.ok || !handler) return

    const htmlRes = await handler(new Request(lease.url))
    expect(htmlRes.status).toBe(200)
    expect(await htmlRes.text()).toContain('requestAnimationFrame')
    const csp = htmlRes.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("script-src 'unsafe-inline' kun-workspace-preview:")
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("frame-src 'none'")
    expect(csp).toContain("worker-src 'none'")
    expect(csp).toContain("base-uri 'none'")
    expect(csp).toContain("form-action 'none'")

    const base = lease.url.replace(/demo\/anim\.html$/, '')
    const siblingJs = await handler(new Request(`${base}demo/app.js`))
    expect(siblingJs.status).toBe(200)
    expect(siblingJs.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(await siblingJs.text()).toBe('window.started = true')

    const nestedJs = await handler(new Request(`${base}demo/lib/helper.js`))
    expect(nestedJs.status).toBe(200)

    // Parent-directory JS, symlinked JS outside entryDir, and sibling HTML are blocked.
    expect((await handler(new Request(`${base}parent.js`))).status).toBe(404)
    expect((await handler(new Request(`${base}demo/escape.js`))).status).toBe(404)
    expect((await handler(new Request(`${base}other.html`))).status).toBe(404)
  })
})
