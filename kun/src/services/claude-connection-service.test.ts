import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeConnectionService } from './claude-connection-service.js'

const execFileAsync = promisify(execFile)
const roots: string[] = []
const previousBinary = process.env.KUN_CLAUDE_BINARY

afterEach(async () => {
  if (previousBinary === undefined) delete process.env.KUN_CLAUDE_BINARY
  else process.env.KUN_CLAUDE_BINARY = previousBinary
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function makeTarball(content: string | { symlinkTo: string }): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'kun-claude-tar-'))
  roots.push(dir)
  const pkgDir = join(dir, 'package')
  await mkdir(pkgDir, { recursive: true })
  const binPath = join(pkgDir, 'claude')
  if (typeof content === 'string') {
    await writeFile(binPath, content, { mode: 0o755 })
  } else {
    await symlink(content.symlinkTo, binPath)
  }
  const archive = join(dir, 'sdk.tgz')
  await execFileAsync('tar', ['-czf', archive, '-C', dir, 'package/claude'])
  return readFile(archive)
}

async function waitForInstallSettled(service: ClaudeConnectionService) {
  let result = await service.status()
  for (let index = 0; index < 100 && result.status === 'downloading'; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    result = await service.status()
  }
  return result
}

function createIsolatedInstallService(dataDir: string, fetchImpl: typeof fetch): ClaudeConnectionService {
  const service = new ClaudeConnectionService({ dataDir, fetch: fetchImpl })
  const downloaded = join(dataDir, 'agent-sdk', process.platform === 'win32' ? 'claude.exe' : 'claude')
  vi.spyOn(
    service as unknown as { resolveBinary: () => Promise<string | undefined> },
    'resolveBinary'
  ).mockImplementation(async () => {
    try {
      await access(downloaded)
      return downloaded
    } catch {
      return undefined
    }
  })
  return service
}

describe('ClaudeConnectionService', () => {
  it.skipIf(process.platform === 'win32')('detects an existing binary and captures setup-token securely', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-claude-service-'))
    roots.push(dataDir)
    const binary = join(dataDir, 'claude-fixture')
    await writeFile(binary, '#!/bin/sh\nprintf "login ready\\nsk-ant-oat-test-secret\\n"\n', { mode: 0o700 })
    await chmod(binary, 0o700)
    process.env.KUN_CLAUDE_BINARY = binary
    const service = new ClaudeConnectionService({ dataDir })

    await expect(service.status()).resolves.toMatchObject({ installed: true, path: binary })
    await expect(service.setupToken()).resolves.toBe('sk-ant-oat-test-secret')
  })

  it.skipIf(process.platform === 'win32')('does not truncate a chunk-split setup-token and stops the child on capture', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-claude-split-'))
    roots.push(dataDir)
    const binary = join(dataDir, 'claude-split')
    const pidFile = join(dataDir, 'child.pid')
    await writeFile(
      binary,
      `#!/bin/sh\necho $$ > "${pidFile}"\nprintf "sk-ant-oat-first"\nsleep 0.05\nprintf -- "-second-part\\n"\nsleep 30\n`,
      { mode: 0o700 }
    )
    await chmod(binary, 0o700)
    process.env.KUN_CLAUDE_BINARY = binary
    const service = new ClaudeConnectionService({ dataDir })
    const controller = new AbortController()
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener')

    await expect(service.setupToken(10_000, controller.signal)).resolves.toBe('sk-ant-oat-first-second-part')
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function))
    const pid = Number((await readFile(pidFile, 'utf8')).trim())
    await vi.waitFor(() => {
      expect(() => process.kill(pid, 0)).toThrow()
    }, { timeout: 5_000 })
  })

  it.skipIf(process.platform === 'win32')('captures a setup-token terminated only by EOF', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-claude-eof-'))
    roots.push(dataDir)
    const binary = join(dataDir, 'claude-eof')
    await writeFile(binary, '#!/bin/sh\nprintf "sk-ant-oat-eof-only"\n', { mode: 0o700 })
    await chmod(binary, 0o700)
    process.env.KUN_CLAUDE_BINARY = binary
    const service = new ClaudeConnectionService({ dataDir })

    await expect(service.setupToken()).resolves.toBe('sk-ant-oat-eof-only')
  })

  it.skipIf(process.platform === 'win32')('captures a setup-token terminated by ANSI escape or punctuation without waiting for EOF', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-claude-delim-'))
    roots.push(dataDir)
    const binary = join(dataDir, 'claude-delim')
    await writeFile(
      binary,
      '#!/bin/sh\nprintf \'{"token":"sk-ant-oat-quoted-delim"}\'\nsleep 30\n',
      { mode: 0o700 }
    )
    await chmod(binary, 0o700)
    process.env.KUN_CLAUDE_BINARY = binary
    const service = new ClaudeConnectionService({ dataDir })

    await expect(service.setupToken(5_000)).resolves.toBe('sk-ant-oat-quoted-delim')
  })

  it.skipIf(process.platform === 'win32')('verifies registry origin, integrity digest, and symlink safety on install', async () => {
    delete process.env.KUN_CLAUDE_BINARY
    const archive = await makeTarball('#!/bin/sh\necho ok\n')
    const sha512 = createHash('sha512').update(archive).digest('base64')
    const tarballUrl = 'https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/sdk.tgz'

    // Rejects off-origin tarball URL.
    const badOriginDir = await mkdtemp(join(tmpdir(), 'kun-claude-origin-'))
    roots.push(badOriginDir)
    const badOriginFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      dist: { tarball: 'https://evil.example/sdk.tgz', integrity: `sha512-${sha512}` }
    }))
    const badOriginService = createIsolatedInstallService(badOriginDir, badOriginFetch)
    await badOriginService.install()
    expect(await waitForInstallSettled(badOriginService)).toMatchObject({
      installed: false,
      status: 'error',
      message: expect.stringContaining('https://registry.npmjs.org')
    })
    expect(badOriginFetch).toHaveBeenCalledTimes(1)
    expect(badOriginFetch.mock.calls[0]?.[1]?.redirect).toBe('error')

    // Rejects missing integrity/shasum.
    const noDigestDir = await mkdtemp(join(tmpdir(), 'kun-claude-nodigest-'))
    roots.push(noDigestDir)
    const noDigestService = createIsolatedInstallService(
      noDigestDir,
      vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ dist: { tarball: tarballUrl } }))
    )
    await noDigestService.install()
    expect(await waitForInstallSettled(noDigestService)).toMatchObject({
      installed: false,
      status: 'error',
      message: expect.stringContaining('integrity')
    })

    // Rejects tampered tarball with mismatched integrity.
    const badDigestDir = await mkdtemp(join(tmpdir(), 'kun-claude-baddigest-'))
    roots.push(badDigestDir)
    const badDigestService = createIsolatedInstallService(
      badDigestDir,
      vi.fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({
          dist: { tarball: tarballUrl, integrity: `sha512-${createHash('sha512').update('other').digest('base64')}` }
        }))
        .mockResolvedValueOnce(new Response(new Uint8Array(archive), { status: 200 }))
    )
    await badDigestService.install()
    expect(await waitForInstallSettled(badDigestService)).toMatchObject({
      installed: false,
      status: 'error',
      message: expect.stringContaining('integrity check failed')
    })

    // Rejects symlink entry inside archive.
    const symlinkArchive = await makeTarball({ symlinkTo: '/etc/passwd' })
    const symlinkDir = await mkdtemp(join(tmpdir(), 'kun-claude-symlink-'))
    roots.push(symlinkDir)
    const symlinkService = createIsolatedInstallService(
      symlinkDir,
      vi.fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({
          dist: {
            tarball: tarballUrl,
            integrity: `sha512-${createHash('sha512').update(symlinkArchive).digest('base64')}`
          }
        }))
        .mockResolvedValueOnce(new Response(new Uint8Array(symlinkArchive), { status: 200 }))
    )
    await symlinkService.install()
    expect(await waitForInstallSettled(symlinkService)).toMatchObject({
      installed: false,
      status: 'error',
      message: expect.stringContaining('invalid')
    })

    // Accepts valid tarball with matching SRI sha512 and installs atomically.
    const goodDir = await mkdtemp(join(tmpdir(), 'kun-claude-good-'))
    roots.push(goodDir)
    const goodFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        dist: { tarball: tarballUrl, integrity: `sha512-${sha512}` }
      }))
      .mockResolvedValueOnce(new Response(new Uint8Array(archive), { status: 200 }))
    const goodService = createIsolatedInstallService(goodDir, goodFetch)
    await goodService.install()
    const installed = await waitForInstallSettled(goodService)
    expect(installed).toMatchObject({
      installed: true,
      status: 'done',
      path: join(goodDir, 'agent-sdk', 'claude')
    })
    expect(goodFetch.mock.calls[1]?.[1]?.redirect).toBe('error')
    expect(await readFile(installed.path!, 'utf8')).toBe('#!/bin/sh\necho ok\n')
  })
})
