import { describe, expect, it } from 'vitest'
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileArtifactStore, InMemoryArtifactStore, type ArtifactStore } from './artifact-store.js'

function runStoreContract(name: string, make: () => Promise<{ store: ArtifactStore; cleanup?: () => Promise<void> }>) {
  describe(name, () => {
    it('stores content and returns a bounded summary + stable id', async () => {
      const { store, cleanup } = await make()
      try {
        const big = 'x'.repeat(10_000)
        const result = await store.put({ content: big, maxInlineChars: 200, source: 'mcp', origin: 'docs/lookup' })
        expect(result.meta.byteSize).toBe(10_000)
        expect(result.summary.truncated).toBe(true)
        expect(result.summary.inline.length).toBeLessThan(400)
        expect(result.meta.id).toBe(result.summary.artifactId)
        expect(await store.get(result.meta.id)).toBe(big)
      } finally {
        await cleanup?.()
      }
    })

    it('dedupes identical content by hash', async () => {
      const { store, cleanup } = await make()
      try {
        const a = await store.put({ content: 'same' })
        const b = await store.put({ content: 'same' })
        expect(a.meta.id).toBe(b.meta.id)
        expect(b.deduped).toBe(true)
      } finally {
        await cleanup?.()
      }
    })

    it('reads a line range on demand', async () => {
      const { store, cleanup } = await make()
      try {
        const content = ['l1', 'l2', 'l3', 'l4', 'l5'].join('\n')
        const { meta } = await store.put({ content })
        expect(await store.readRange(meta.id, { startLine: 2, endLine: 4 })).toBe('l2\nl3\nl4')
      } finally {
        await cleanup?.()
      }
    })

    it('reads a byte range on demand', async () => {
      const { store, cleanup } = await make()
      try {
        const { meta } = await store.put({ content: 'abcdefghij' })
        expect(await store.readRange(meta.id, { offset: 2, length: 3 })).toBe('cde')
      } finally {
        await cleanup?.()
      }
    })

    it('returns null for an unknown id', async () => {
      const { store, cleanup } = await make()
      try {
        expect(await store.get('art_missing')).toBeNull()
        expect(await store.readRange('art_missing', {})).toBeNull()
        expect(await store.stat('art_missing')).toBeNull()
      } finally {
        await cleanup?.()
      }
    })

    it('records source metadata', async () => {
      const { store, cleanup } = await make()
      try {
        const { meta } = await store.put({ content: 'hi', source: 'web', origin: 'web_fetch' })
        const stat = await store.stat(meta.id)
        expect(stat).toMatchObject({ source: 'web', origin: 'web_fetch' })
      } finally {
        await cleanup?.()
      }
    })

    it('tracks every deduplicated origin so retention cannot delete shared content', async () => {
      const { store, cleanup } = await make()
      try {
        const first = await store.put({ content: 'shared', origin: 'graph:run_1' })
        await store.put({ content: 'shared', origin: 'web_fetch' })
        expect(await store.stat(first.meta.id)).toMatchObject({
          origins: ['graph:run_1', 'web_fetch'],
          originHistoryComplete: true
        })
        expect(await store.list?.()).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: first.meta.id })
        ]))
      } finally {
        await cleanup?.()
      }
    })

    it('merges linked owners and deletes only after the final owner is released', async () => {
      const { store, cleanup } = await make()
      try {
        const first = await store.put({
          content: 'linked child result',
          linkedOwners: ['thread:parent', 'child:one']
        })
        const second = await store.put({
          content: 'linked child result',
          linkedOwners: ['child:two']
        })
        expect(second.deduped).toBe(true)
        expect((await store.stat(first.meta.id))?.linkedOwners).toEqual([
          'thread:parent',
          'child:one',
          'child:two'
        ])

        expect(await store.releaseOwner?.('child:one')).toEqual({ released: 1, deleted: 0 })
        expect(await store.get(first.meta.id)).toBe('linked child result')
        expect(await store.releaseOwner?.('thread:parent')).toEqual({ released: 1, deleted: 0 })
        expect(await store.releaseOwner?.('child:two')).toEqual({ released: 1, deleted: 1 })
        expect(await store.get(first.meta.id)).toBeNull()
      } finally {
        await cleanup?.()
      }
    })

    it('never adopts or reclaims a legacy unlinked artifact', async () => {
      const { store, cleanup } = await make()
      try {
        const legacy = await store.put({ content: 'legacy shared content' })
        await store.put({
          content: 'legacy shared content',
          linkedOwners: ['child:new']
        })
        expect(await store.stat(legacy.meta.id)).not.toHaveProperty('retention')
        expect(await store.releaseOwner?.('child:new')).toEqual({ released: 0, deleted: 0 })
        expect(await store.get(legacy.meta.id)).toBe('legacy shared content')
      } finally {
        await cleanup?.()
      }
    })

    it('promotes a linked artifact to ordinary retention when an unlinked caller dedupes it', async () => {
      const { store, cleanup } = await make()
      try {
        const linked = await store.put({
          content: 'later shared outside the child session',
          linkedOwners: ['child:one']
        })
        await store.put({ content: 'later shared outside the child session' })
        expect(await store.stat(linked.meta.id)).not.toHaveProperty('retention')
        expect(await store.releaseOwner?.('child:one')).toEqual({ released: 0, deleted: 0 })
        expect(await store.get(linked.meta.id)).toBe('later shared outside the child session')
      } finally {
        await cleanup?.()
      }
    })

    it('batches linked owner releases and keeps the owner index consistent across mutations', async () => {
      const { store, cleanup } = await make()
      try {
        // Warm the owner index on an unknown owner before creating linked artifacts.
        expect(await store.releaseOwners?.(['thread:empty', 'child:empty'])).toEqual({
          released: 0,
          deleted: 0
        })

        const shared = await store.put({
          content: 'shared across parent and children',
          linkedOwners: ['thread:parent', 'child:one', 'child:two']
        })
        const kept = await store.put({
          content: 'owned by another thread',
          linkedOwners: ['thread:other']
        })

        expect(await store.releaseOwners?.(['thread:parent', 'child:one'])).toEqual({
          released: 2,
          deleted: 0
        })
        expect((await store.stat(shared.meta.id))?.linkedOwners).toEqual(['child:two'])

        expect(await store.releaseOwners?.(['child:two', 'child:two'])).toEqual({
          released: 1,
          deleted: 1
        })
        expect(await store.get(shared.meta.id)).toBeNull()
        expect(await store.get(kept.meta.id)).toBe('owned by another thread')
      } finally {
        await cleanup?.()
      }
    })
  })
}

runStoreContract('InMemoryArtifactStore', async () => ({
  store: new InMemoryArtifactStore(() => '2026-06-29T00:00:00.000Z')
}))

runStoreContract('FileArtifactStore', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kun-artifacts-'))
  return {
    store: new FileArtifactStore(dir, () => '2026-06-29T00:00:00.000Z'),
    cleanup: () => rm(dir, { recursive: true, force: true })
  }
})

describe('FileArtifactStore streaming reads', () => {
  it('serializes concurrent writes so the artifact quota cannot race', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-artifact-quota-'))
    try {
      const store = new FileArtifactStore(dir, () => 't0', { maxArtifacts: 1 })
      const [first, second] = await Promise.allSettled([
        store.put({ content: 'first artifact' }),
        store.put({ content: 'second artifact' })
      ])

      expect([first, second].filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      expect([first, second].filter((result) => result.status === 'rejected')).toHaveLength(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('writes artifact data and metadata with private filesystem permissions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-artifact-private-'))
    try {
      const store = new FileArtifactStore(dir, () => 't0')
      const result = await store.put({ content: 'sensitive artifact' })

      if (process.platform !== 'win32') {
        expect((await stat(dir)).mode & 0o777).toBe(0o700)
        expect((await stat(join(dir, `${result.meta.id}.bin`))).mode & 0o777).toBe(0o600)
        expect((await stat(join(dir, `${result.meta.id}.json`))).mode & 0o777).toBe(0o600)
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('seeks a byte range and a line window from a large artifact without loading it whole', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-artifacts-'))
    try {
      const store = new FileArtifactStore(dir, () => 't0')
      const lines = Array.from({ length: 100_000 }, (_, i) => `line ${i + 1}`)
      const content = lines.join('\n')
      const { meta } = await store.put({ content })
      // Line window stops early — only the selected lines come back.
      expect(await store.readRange(meta.id, { startLine: 5, endLine: 7 })).toBe('line 5\nline 6\nline 7')
      // Byte range seek.
      expect(await store.readRange(meta.id, { offset: 0, length: 6 })).toBe('line 1')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('returns the trailing line when no final newline and the range covers it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-artifacts-'))
    try {
      const store = new FileArtifactStore(dir, () => 't0')
      const { meta } = await store.put({ content: 'a\nb\nc' })
      expect(await store.readRange(meta.id, { startLine: 3, endLine: 3 })).toBe('c')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('stitches a multibyte UTF-8 char split across a 64KiB read boundary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-artifacts-'))
    try {
      const store = new FileArtifactStore(dir, () => 't0')
      // Pad so a 3-byte char (世) straddles the 65536-byte chunk boundary, then
      // read the line that contains it; without incremental decoding the char
      // would surface as replacement characters.
      const head = 'a'.repeat(65_535)
      const content = `${head}世界\nsecond line`
      const { meta } = await store.put({ content })
      const firstLine = await store.readRange(meta.id, { startLine: 1, endLine: 1 })
      expect(firstLine).toBe(`${head}世界`)
      expect(firstLine).not.toContain('\uFFFD')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('readArtifactBounded', () => {
  it('pages UTF-8 text without replacement characters or skipped bytes', async () => {
    const { readArtifactBounded } = await import('./artifact-store.js')
    const store = new InMemoryArtifactStore(() => 't0')
    const { meta } = await store.put({ content: '中文测试' })
    const pages: string[] = []
    let offset = 0
    while (offset < meta.byteSize) {
      const page = await readArtifactBounded(store, meta.id, meta, { offset, length: 2 })
      expect(page).not.toBeNull()
      pages.push(page!.content)
      expect(page!.content).not.toContain('�')
      if (!page!.nextOffset) break
      expect(page!.nextOffset).toBeGreaterThan(offset)
      offset = page!.nextOffset
    }
    expect(pages.join('')).toBe('中文测试')
  })

  it('clamps a no-range read to the byte cap and returns a cursor', async () => {
    const { readArtifactBounded, ARTIFACT_MAX_READ_BYTES } = await import('./artifact-store.js')
    const store = new InMemoryArtifactStore(() => 't0')
    const big = 'x'.repeat(ARTIFACT_MAX_READ_BYTES + 5_000)
    const { meta } = await store.put({ content: big })
    const result = await readArtifactBounded(store, meta.id, meta, {})
    expect(result).not.toBeNull()
    expect(Buffer.byteLength(result!.content, 'utf8')).toBe(ARTIFACT_MAX_READ_BYTES)
    expect(result!.truncated).toBe(true)
    expect(result!.nextOffset).toBe(ARTIFACT_MAX_READ_BYTES)
  })

  it('clamps an oversized line range to the line cap and returns a line cursor', async () => {
    const { readArtifactBounded, ARTIFACT_MAX_READ_LINES } = await import('./artifact-store.js')
    const store = new InMemoryArtifactStore(() => 't0')
    const content = Array.from({ length: ARTIFACT_MAX_READ_LINES + 500 }, (_, i) => `l${i + 1}`).join('\n')
    const { meta } = await store.put({ content })
    const result = await readArtifactBounded(store, meta.id, meta, { startLine: 1, endLine: ARTIFACT_MAX_READ_LINES + 500 })
    expect(result).not.toBeNull()
    expect(result!.range.endLine).toBe(ARTIFACT_MAX_READ_LINES)
    expect(result!.truncated).toBe(true)
    expect(result!.nextStartLine).toBe(ARTIFACT_MAX_READ_LINES + 1)
  })

  it('reports not-truncated and no cursor when the whole artifact fits', async () => {
    const { readArtifactBounded } = await import('./artifact-store.js')
    const store = new InMemoryArtifactStore(() => 't0')
    const { meta } = await store.put({ content: 'small content' })
    const result = await readArtifactBounded(store, meta.id, meta, {})
    expect(result!.content).toBe('small content')
    expect(result!.truncated).toBe(false)
    expect(result!.nextOffset).toBeUndefined()
  })

  it.each(['memory', 'file'] as const)(
    'enforces ARTIFACT_MAX_READ_BYTES on single-line and multi-line reads (%s)',
    async (kind) => {
      const { readArtifactBounded, ARTIFACT_MAX_READ_BYTES } = await import('./artifact-store.js')
      const dir = kind === 'file' ? await mkdtemp(join(tmpdir(), 'kun-artifact-line-cap-')) : undefined
      const store: ArtifactStore = kind === 'file'
        ? new FileArtifactStore(dir!, () => 't0')
        : new InMemoryArtifactStore(() => 't0')
      try {
        // Oversized single line with a 3-byte UTF-8 char straddling the 1 MiB cap.
        const longLine = `${'a'.repeat(ARTIFACT_MAX_READ_BYTES - 1)}中${'z'.repeat(1024)}`
        const single = await store.put({ content: `${longLine}\nsecond line` })
        const page = await readArtifactBounded(store, single.meta.id, single.meta, {
          startLine: 1,
          endLine: 2
        })
        expect(page).not.toBeNull()
        expect(Buffer.byteLength(page!.content, 'utf8')).toBe(ARTIFACT_MAX_READ_BYTES - 1)
        expect(page!.content).not.toContain('\uFFFD')
        expect(page!.truncated).toBe(true)
        expect(page!.range).toEqual({ startLine: 1, endLine: 1 })
        expect(page!.nextOffset).toBe(ARTIFACT_MAX_READ_BYTES - 1)
        expect(page!.nextStartLine).toBeUndefined()

        // Skipping the oversized line 1 reads line 2 cleanly.
        const line2 = await readArtifactBounded(store, single.meta.id, single.meta, {
          startLine: 2,
          endLine: 2
        })
        expect(line2?.content).toBe('second line')
        expect(line2?.truncated).toBe(false)

        // Multi-line artifact over the byte cap returns complete lines only.
        const chunkLine = 'b'.repeat(400_000)
        const multi = await store.put({ content: [chunkLine, chunkLine, chunkLine, chunkLine].join('\n') })
        const firstPage = await readArtifactBounded(store, multi.meta.id, multi.meta, {
          startLine: 1,
          endLine: 4
        })
        expect(firstPage?.range).toEqual({ startLine: 1, endLine: 2 })
        expect(firstPage?.truncated).toBe(true)
        expect(firstPage?.nextStartLine).toBe(3)
        expect(firstPage?.content).toBe(`${chunkLine}\n${chunkLine}`)
      } finally {
        if (dir) await rm(dir, { recursive: true, force: true })
      }
    }
  )

  it('returns empty non-truncated without nextStartLine when endLine < startLine and rejects non-finite numbers', async () => {
    const { readArtifactBounded } = await import('./artifact-store.js')
    const store = new InMemoryArtifactStore(() => 't0')
    const { meta } = await store.put({ content: 'l1\nl2\nl3\nl4\nl5' })

    const inverted = await readArtifactBounded(store, meta.id, meta, { startLine: 4, endLine: 2 })
    expect(inverted).toEqual({
      content: '',
      range: { startLine: 4, endLine: 2 },
      truncated: false
    })
    expect(inverted?.nextStartLine).toBeUndefined()
    await expect(readArtifactBounded(store, 'art_deadbeef', meta, { startLine: 4, endLine: 2 }))
      .resolves.toBeNull()

    await expect(readArtifactBounded(store, meta.id, meta, { startLine: Number.NaN }))
      .rejects.toThrow(RangeError)
    await expect(readArtifactBounded(store, meta.id, meta, { endLine: Number.POSITIVE_INFINITY }))
      .rejects.toThrow(RangeError)
    await expect(readArtifactBounded(store, meta.id, meta, { offset: Number.NaN }))
      .rejects.toThrow(RangeError)
    await expect(readArtifactBounded(store, meta.id, meta, { length: Number.NEGATIVE_INFINITY }))
      .rejects.toThrow(RangeError)
  })

  it('advances nextOffset by raw bytes consumed on invalid UTF-8 and terminates on truncated UTF-8 at EOF', async () => {
    const { readArtifactBounded } = await import('./artifact-store.js')
    const dir = await mkdtemp(join(tmpdir(), 'kun-artifact-raw-utf8-'))
    try {
      const store = new FileArtifactStore(dir, () => 't0')
      const { meta } = await store.put({ content: 'xyz' })
      // Overwrite .bin with invalid UTF-8 [0xFF, 'a', 'b'] (3 raw bytes).
      await writeFile(join(dir, `${meta.id}.bin`), Buffer.from([0xff, 0x61, 0x62]))

      const first = await readArtifactBounded(store, meta.id, meta, { offset: 0, length: 2 })
      expect(first?.content).toBe('\uFFFDa')
      expect(first?.range).toEqual({ offset: 0, length: 2 })
      expect(first?.truncated).toBe(true)
      expect(first?.nextOffset).toBe(2)

      const second = await readArtifactBounded(store, meta.id, meta, { offset: 2, length: 2 })
      expect(second?.content).toBe('b')
      expect(second?.range).toEqual({ offset: 2, length: 1 })
      expect(second?.truncated).toBe(false)
      expect(second?.nextOffset).toBeUndefined()

      // Truncated UTF-8 sequence at EOF must flush instead of looping with bytesConsumed === 0.
      await writeFile(join(dir, `${meta.id}.bin`), Buffer.from([0x61, 0xe4, 0xb8]))
      const eof = await readArtifactBounded(store, meta.id, meta, { offset: 0, length: 3 })
      expect(eof?.content).toBe('a\uFFFD')
      expect(eof?.range).toEqual({ offset: 0, length: 3 })
      expect(eof?.truncated).toBe(false)
      expect(eof?.nextOffset).toBeUndefined()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rewrites corrupted metadata atomically on deduplicated put', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-artifact-corrupt-meta-'))
    try {
      const store = new FileArtifactStore(dir, () => 't0')
      const first = await store.put({ content: 'heal me', origin: 'tool_a' })
      await writeFile(join(dir, `${first.meta.id}.json`), '{broken-json', 'utf8')
      expect(await store.stat(first.meta.id)).toBeNull()

      const second = await store.put({ content: 'heal me', origin: 'tool_a', linkedOwners: ['child:1'] })
      expect(second.deduped).toBe(true)
      const healed = await store.stat(first.meta.id)
      expect(healed).toMatchObject({
        id: first.meta.id,
        byteSize: 7,
        lineCount: 1,
        origin: 'tool_a'
      })
      expect(healed?.retention).toBeUndefined()
      expect(healed?.linkedOwners).toBeUndefined()
      expect(healed?.originHistoryComplete).toBeUndefined()
      expect(await store.releaseOwner('child:1')).toEqual({ released: 0, deleted: 0 })
      expect(await store.get(first.meta.id)).toBe('heal me')
      expect((await readdir(dir)).some((entry) => entry.endsWith('.tmp'))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.each(['memory', 'file'] as const)(
    'finishes the first multibyte UTF-8 codepoint in LineWindowCollector when maxBytes < charLen (%s)',
    async (kind) => {
      const { readArtifactBounded } = await import('./artifact-store.js')
      const dir = kind === 'file' ? await mkdtemp(join(tmpdir(), 'kun-artifact-utf8-line-')) : undefined
      const store: ArtifactStore = kind === 'file'
        ? new FileArtifactStore(dir!, () => 't0')
        : new InMemoryArtifactStore(() => 't0')
      try {
        const { meta } = await store.put({ content: '中文\nsecond' })
        const page = await readArtifactBounded(store, meta.id, meta, { startLine: 1, endLine: 2, maxBytes: 1 })
        expect(page).toMatchObject({
          content: '中',
          range: { startLine: 1, endLine: 1 },
          truncated: true,
          nextOffset: 3
        })
        expect(page?.content).not.toContain('\uFFFD')
        expect(page?.nextStartLine).toBeUndefined()

        const tail = await readArtifactBounded(store, meta.id, meta, { offset: page!.nextOffset!, length: 16 })
        expect(tail?.content).toBe('文\nsecond')
      } finally {
        if (dir) await rm(dir, { recursive: true, force: true })
      }
    }
  )

  it('computes accurate fallback line bounds and omits nextStartLine on partial first line', async () => {
    const { readArtifactBounded } = await import('./artifact-store.js')
    const lines = ['aaaa', 'bbbb', 'cccc', 'dddd']
    const customStore: ArtifactStore = {
      put: async () => { throw new Error('unused') },
      get: async () => lines.join('\n'),
      stat: async () => null,
      readRange: async (_id, opts) => {
        const start = (opts.startLine ?? 1) - 1
        const end = opts.endLine ?? lines.length
        return lines.slice(start, end).join('\n')
      }
    }
    const meta = { id: 'art_1234', byteSize: 19, lineCount: 4, createdAt: 't0' }
    const multi = await readArtifactBounded(customStore, meta.id, meta, { startLine: 1, endLine: 4, maxBytes: 9 })
    expect(multi).toEqual({
      content: 'aaaa\nbbbb',
      range: { startLine: 1, endLine: 2 },
      truncated: true,
      nextStartLine: 3
    })

    const partial = await readArtifactBounded(customStore, meta.id, meta, { startLine: 1, endLine: 4, maxBytes: 2 })
    expect(partial).toEqual({
      content: 'aa',
      range: { startLine: 1, endLine: 1 },
      truncated: true
    })
    expect(partial?.nextStartLine).toBeUndefined()
  })

  it('skips corrupt metadata with non-finite or negative byteSize/lineCount in list() and enforceQuota()', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-artifact-bad-quota-'))
    try {
      const store = new FileArtifactStore(dir, () => 't0', { maxTotalBytes: 10 })
      await writeFile(join(dir, 'art_deadbeef.json'), JSON.stringify({
        id: 'art_deadbeef', byteSize: 'oops', lineCount: 1, createdAt: 't0'
      }))
      await writeFile(join(dir, 'art_cafebabe.json'), JSON.stringify({
        id: 'art_cafebabe', byteSize: -100, lineCount: 1, createdAt: 't0'
      }))
      expect(await store.list()).toEqual([])
      await store.put({ content: '123456' })
      await expect(store.put({ content: 'abcdef' })).rejects.toThrow(/quota/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
