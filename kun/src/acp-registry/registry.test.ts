import { afterEach, expect, it, vi } from 'vitest'
import { gzipSync } from 'node:zlib'
import { mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ZipFile } from 'yazl'
import { ACP_REGISTRY_INDEX } from '../contracts/acp-registry.js'
import { HarnessesConfigSchema } from '../config/kun-config-harnesses.js'
import { HarnessCatalog } from '../harness/harness-catalog.js'
import { AcpRegistry } from './service.js'
import { parseRegistry, registryPlatform, sha256 } from './catalog.js'
import { installArtifact } from './artifact.js'

// Local v1 registry.schema.json + agent.schema.json shapes. Artifact bytes are inert text.
const platform = 'darwin-aarch64'
const repository = 'https://github.com/fixture/demo'
const archive = `${repository}/releases/download/v1.0.0/demo.tar.gz`
const base = { id: 'demo', name: 'Example', description: 'local fixture', version: '1.0.0', repository, license_url: `${repository}/license` }
const fixture = (distribution: unknown) => ({ version: '1.0.0', agents: [{ ...base, distribution }] })
const target = (sha: string) => ({ archive, cmd: './demo', sha256: sha, args: ['serve'] })
const binary = (item: unknown) => fixture({ binary: { [platform]: item } })
const choice = (value: unknown, kind = 'binary') => ({ id: 'demo', version: '1.0.0', fingerprint: parseRegistry(value, platform).agents[0].fingerprint, kind, confirm: true })
const payload = Buffer.from('not executable')
let dir: string
async function workspace() { dir = await mkdtemp(join(tmpdir(), 'acp-fixture-')); return dir }
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }) })

function tar(name = './demo', type = '0') {
  const data = Buffer.alloc(2048)
  data.write(name)
  data.write(payload.length.toString(8).padStart(11, '0'), 124)
  data.fill(32, 148, 156)
  data.write(type, 156)
  data.write(data.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148)
  payload.copy(data, 512)
  return gzipSync(data)
}

async function zip(mode: number) {
  const file = new ZipFile()
  file.addBuffer(payload, 'demo', { mode })
  file.end()
  const chunks: Buffer[] = []
  for await (const chunk of file.outputStream) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

it('maps host OS/CPU/libc without borrowing another platform or a preview', () => {
  expect(registryPlatform('darwin', 'arm64')).toBe(platform)
  expect(registryPlatform('win32', 'x64')).toBe('windows-x86_64')
  expect(registryPlatform('linux', 'arm64', true)).toBe('linux-aarch64-musl')
  const value = binary(target('a'.repeat(64)))
  expect(parseRegistry(value, 'linux-aarch64-musl').agents[0].options[0].unsupported).toBe('platform')
  expect(() => parseRegistry({ ...value, version: '2.0.0' })).toThrow()
  expect(() => parseRegistry({ ...value, agents: [...value.agents, ...value.agents] })).toThrow(/Duplicate/)
  expect(parseRegistry({ ...value, agents: [{ ...value.agents[0], id: '../oops' }] }).agents).toHaveLength(0)
})

it('skips malformed metadata without losing stable entries or selecting preview releases', () => {
  const value = fixture({ npx: { package: 'demo@1.0.0' } })
  const stable = value.agents[0]
  const index = parseRegistry({ ...value, agents: [
    { ...stable, id: 'other', repository: 'not a URL' },
    { ...stable, preview: { version: '2.0.0-preview.1', distribution: { npx: { package: 'other@2.0.0-preview.1' } } } }
  ] }, platform)
  expect(index.agents).toHaveLength(1)
  expect(index.agents[0].options[0].source).toBe('demo@1.0.0')
})

it.each([
  [{ archive: 'https://evil.invalid/f.zip' }, 'source'], [{ archive: `${repository}/releases/download/../foo.zip` }, 'source'],
  [{ archive: archive.replace('fixture', 'another') }, 'source'], [{ sha256: undefined }, 'digest'], [{ sha256: '123' }, 'digest'],
  [{ cmd: '../bad' }, 'launch'], [{ cmd: 'C:\\temp\\bad' }, 'launch'], [{ cmd: '/bin/sh' }, 'launch'],
  [{ env: { NODE_OPTIONS: '-r bad' } }, 'launch'], [{ args: ['$(oops)'] }, 'launch'], [{ archive: archive + '.dmg' }, 'format']
])('disables unsafe binary %j', (patch, reason) => {
  expect(parseRegistry(binary({ ...target('a'.repeat(64)), ...patch }), platform).agents[0].options[0].unsupported).toBe(reason)
})

it.each(['demo', 'demo@latest', 'demo@^1', '../demo@1.0.0', '--package=foo@1.0.0', 'demo@1.0.1', 'git+https://example.com@1.0.0'])('rejects untrusted package spec %s', name => {
  expect(parseRegistry(fixture({ npx: { package: name } }), platform).agents[0].options[0].unsupported).toBe('pin')
})

it.each([['npx', '@fixture/demo@1.0.0'], ['uvx', 'demo==1.0.0']])('prepares only a pinned %s definition and round-trips the actual catalog', async (kind, spec) => {
  const value = fixture({ [kind]: { package: spec, args: ['--acp'] } })
  const fetcher = vi.fn(async () => Response.json(value))
  const registry = new AcpRegistry(fetcher, platform)
  const receipt = await registry.prepare(choice(value, kind), await workspace(), new AbortController().signal)
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(ACP_REGISTRY_INDEX, expect.objectContaining({ redirect: 'manual' }))
  expect(await readdir(dir)).toEqual([])
  expect(receipt.args).toContain(spec)
  const settings = HarnessesConfigSchema.parse({ providers: { 'registry-demo': {
    extends: 'acp', label: base.name, command: receipt.command, args: { mode: 'replace', values: receipt.args }, acpRegistry: receipt
  } } })
  const catalog = new HarnessCatalog({ providers: () => settings.providers })
  expect(catalog.get('registry-demo')).toMatchObject({ transport: 'acp', launch: { command: kind, args: receipt.args } })
})

it('rejects injected fields, missing confirmation, stale selections and unsafe redirects before writing', async () => {
  const value = binary(target(sha256(tar())))
  const fetcher = vi.fn(async (url: unknown) => url === archive ? Response.redirect('https://evil.invalid') : Response.json(value))
  const registry = new AcpRegistry(fetcher, platform)
  const selection = choice(value)
  await workspace()
  const prepare = (patch: object) => registry.prepare({ ...selection, ...patch }, dir, new AbortController().signal)
  await expect(prepare({ url: archive })).rejects.toThrow()
  await expect(prepare({ confirm: false })).rejects.toThrow()
  expect(fetcher).not.toHaveBeenCalled()
  await expect(prepare({ fingerprint: '0'.repeat(64) })).rejects.toThrow(/changed/)
  await expect(prepare({})).rejects.toThrow(/redirect/)
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(await readdir(dir)).toEqual([])
})

it('verifies archive bytes, follows just the release CDN and stages updates separately', async () => {
  const bytes = tar()
  const value = binary(target(sha256(bytes)))
  const cdn = 'https://release-assets.githubusercontent.com/asset?signature=test'
  const fetcher = vi.fn(async (url: unknown) => url === archive ? Response.redirect(cdn) :
    url === cdn ? new Response(new Uint8Array(bytes)) : Response.json(value))
  const registry = new AcpRegistry(fetcher, platform)
  await workspace()
  const prepare = () => registry.prepare(choice(value), dir, new AbortController().signal)
  const first = await prepare(), second = await prepare()
  expect(second.command).not.toBe(first.command)
  expect(await readFile(first.command)).toEqual(payload)
  expect(await readFile(second.command)).toEqual(payload)
  expect(first.sha256).toBe(sha256(bytes))
})

it('rejects bad checksums, tar traversal, links, and a symlinked install directory', async () => {
  await workspace()
  await expect(installArtifact(dir, tar(), 'f'.repeat(64), false, 'demo')).rejects.toThrow(/SHA-256/)
  for (const bytes of [tar('../demo'), tar('demo', '2'), tar('/demo'), tar('demo', '1')]) {
    await expect(installArtifact(dir, bytes, sha256(bytes), false, 'demo')).rejects.toThrow()
  }
  expect(await readdir(dir)).toEqual([])
  await symlink(dir, join(dir, 'acp-registry'), 'junction')
  const bytes = tar()
  await expect(installArtifact(dir, bytes, sha256(bytes), false, 'demo')).rejects.toThrow(/directory/)
})

it('extracts a single regular zip member and refuses symlinks', async () => {
  await workspace()
  const file = await zip(0o100755), link = await zip(0o120777)
  await expect(installArtifact(dir, link, sha256(link), true, 'demo')).rejects.toThrow()
  expect(await readFile(await installArtifact(dir, file, sha256(file), true, 'demo'))).toEqual(payload)
})
