import { describe, it, expect, vi } from 'vitest'
import { pack } from 'tar-stream'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { dshMarket, parseIndex, originOf } from './market'
import { inspectBundle, unpack } from './resources'
import * as network from './network'
import type { DshRelease } from '../../shared/dsh-market'
const item: DshRelease = {
  name: 'dsh-example',
  version: '1.0.0',
  title: 'Pack',
  description: '',
  source: { type: 'npm' }
}
const pkg = {
  name: item.name,
  version: item.version,
  dsh: { bundle: { patch: './cordis.patch.yml' } },
  peerDependencies: { '@deepseek-ai/dsh': '>=9.0.0' },
  scripts: { install: 'never' }
}
const files = new Map([
  ['package.json', Buffer.from(JSON.stringify(pkg))],
  [
    'cordis.patch.yml',
    Buffer.from(
      '- insert:\n    - name: demo\n      config:\n        mcpServers:\n          docs:\n            command: npx\n            args: ["demo@1.2.3"]'
    )
  ],
  ['skills/review/SKILL.md', Buffer.from('---\nname: review\ndescription: Review\n---\nUse this skill')],
  [
    'mcp.json',
    Buffer.from(
      JSON.stringify({
        mcpServers: {
          bad: { command: 'sh' },
          unpinned: { command: 'npx', args: ['demo'] },
          web: { url: 'https://example.org/mcp' }
        }
      })
    )
  ]
])
async function archive(entries = files) {
  const tar = pack()
  for (const [name, data] of entries) tar.entry({ name: 'package/' + name }, data)
  tar.finalize()
  const chunks: Buffer[] = []
  for await (const chunk of tar) if (Buffer.isBuffer(chunk)) chunks.push(chunk)
  return gzipSync(Buffer.concat(chunks))
}
describe('DSH market', () => {
  it('reads localized index, filters invalid releases and pins github', () => {
    const source = { type: 'git', url: 'https://github.com/org/repo.git', commit: 'a'.repeat(40) }
    const r = parseIndex(
      {
        format: 1,
        plugins: [
          {
            name: item.name,
            title: { zh: '插件' },
            versions: [
              { version: 'latest', source },
              { version: '1.1.0-beta.1', source },
              { version: '1.0.0', source }
            ]
          }
        ]
      },
      { op: 'search', query: '插件', locale: 'zh', offset: 0 }
    )
    expect(r.skipped).toBe(1)
    expect(r.items[0].version).toBe('1.0.0')
    expect(originOf(r.items[0])).toBe(`https://codeload.github.com/org/repo/tar.gz/${source.commit}`)
    expect(() => originOf({ ...item, source: { type: 'npm', registry: 'https://example.org' } })).toThrow()
  })
  it('audits npm identity, hash, patch, deps and extracts only portable data', async () => {
    const bytes = await archive()
    const metadata = {
      ...pkg,
      dist: {
        tarball: `https://registry.npmjs.org/${item.name}/-/${item.name}-${item.version}.tgz`,
        integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`
      }
    }
    const mock = vi
      .spyOn(network, 'download')
      .mockResolvedValueOnce(Buffer.from(JSON.stringify(metadata)))
      .mockResolvedValueOnce(bytes)
      .mockResolvedValueOnce(Buffer.from(JSON.stringify(metadata)))
      .mockResolvedValueOnce(Buffer.from('tampered'))
    try {
      const result = await dshMarket({ op: 'inspect', release: item })
      if (!('report' in result)) throw Error('missing report')
      expect(result.report.plugins).toEqual(['demo'])
      expect(result.report.resources.map((r) => r.id)).toEqual(['review', 'dsh-docs', 'dsh-web'])
      expect(result.report.issues.join()).toMatch(/incompatible baseline/)
      expect(result.report.issues.join()).toContain('Lifecycle')
      await expect(dshMarket({ op: 'inspect', release: item })).rejects.toThrow(/integrity/)
    } finally {
      mock.mockRestore()
    }
  })
  it('rejects traversal, identity mismatch, invalid YAML and mismatched engines', async () => {
    await expect(unpack(await archive(new Map([['../outside', Buffer.from('x')]])), 'package/')).rejects.toThrow()
    await expect(inspectBundle({ ...item, name: 'other' }, files)).rejects.toThrow(/identity/)
    await expect(inspectBundle({ ...item, engine: '*' }, files)).rejects.toThrow(/engine/)
    await expect(inspectBundle(item, new Map(files).set('cordis.patch.yml', Buffer.from('[')))).rejects.toThrow()
  })
  it.each(['https://127.0.0.1/test', 'http://example.com', 'https://a:b@example.com', 'https://[::1]/'])(
    'rejects %s',
    async (url) => {
      await expect(network.publicTarget(url)).rejects.toThrow()
    }
  )
})
