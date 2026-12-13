import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { KUBAI_LINE_DATA } from '../components/icons/kubai-line-data'
import { kubaiIcons, lucideIcons, searchDesignIcons } from './design-icon-catalog'

describe('kubaiIcons', () => {
  it('maps all 68 bundled drawings one-to-one to IDs and real exports', () => {
    const source = readFileSync(new URL('../components/icons/kubai-main-icons.ts', import.meta.url), 'utf8')
    const exportsByDrawing = [...source.matchAll(/export const (\w+) = makeIcon\('([^']+)'/g)]
      .map(([, component, drawing]) => [drawing, component])
    const catalogByDrawing = kubaiIcons.map(({ name, component }) => [name, component])

    expect(kubaiIcons).toHaveLength(68)
    expect(kubaiIcons.map(({ name }) => name).sort()).toEqual(Object.keys(KUBAI_LINE_DATA).sort())
    expect(catalogByDrawing.sort()).toEqual(exportsByDrawing.sort())
    expect(new Set(kubaiIcons.map(({ component }) => component)).size).toBe(68)
    for (const entry of kubaiIcons) {
      expect(entry.name).toMatch(/^[a-z]+(?:-[a-z]+)*$/)
      expect(entry.collection).toBe('kubai-line')
      expect(entry.id).toBe(`kubai-line:${entry.name}`)
    }
  })

  it('can find every Kubai drawing by at least one Chinese keyword', () => {
    for (const entry of kubaiIcons) {
      const term = entry.keywords.match(/\p{Script=Han}+/u)?.[0] ?? ''
      expect(term, entry.id).not.toBe('')
      expect(searchDesignIcons(kubaiIcons, term), entry.id).toContain(entry)
    }
  })
})

describe('lucideIcons', () => {
  it('uses canonical kebab-case IDs without changing the supplied component names', () => {
    const cases = [
      ['ArrowUp', 'arrow-up'],
      ['QrCode', 'qr-code'],
      ['AArrowDown', 'a-arrow-down'],
      ['Trash2', 'trash-2'],
      ['Heading1', 'heading-1'],
      ['Volume2', 'volume-2'],
      ['Grid2X2', 'grid-2x2'],
      ['Grid3x3', 'grid-3x3'],
      ['Move3D', 'move-3d'],
      ['ArrowDown01', 'arrow-down-0-1']
    ] as const

    expect(lucideIcons(cases.map(([component]) => component))).toEqual(
      cases.map(([component, name]) => ({
        id: `lucide:${name}`,
        name,
        collection: 'lucide',
        component,
        keywords: expect.any(String)
      }))
    )
  })

  it('ignores malformed and duplicate input without requiring a Lucide import', () => {
    expect(lucideIcons([])).toEqual([])
    const entries = lucideIcons(['', 'house', 'not-an-export', 'House', 'House'])
    expect(entries.map(({ component }) => component)).toEqual(['House'])
  })
})

describe('searchDesignIcons', () => {
  const entries = Object.freeze([
    ...lucideIcons(['House', 'User', 'Trash2', 'Copy', 'Search', 'Folder', 'FolderOpen']),
    ...kubaiIcons
  ])
  const ids = (query: string) => searchDesignIcons(entries, query).map(({ id }) => id)

  it.each([
    ['首页', 'lucide:house'],
    ['home', 'lucide:house'],
    ['用户', 'lucide:user'],
    ['USER', 'lucide:user'],
    ['删除', 'lucide:trash-2'],
    ['delete', 'lucide:trash-2'],
    ['复制', 'lucide:copy'],
    ['copy', 'lucide:copy'],
    ['刷新', 'kubai-line:rotate-cw'],
    ['refresh', 'kubai-line:rotate-cw'],
    ['BAR CHART', 'kubai-line:chart-bar'],
    ['KubaiMessagePlus', 'kubai-line:message-square-plus']
  ])('finds %s by canonical name, translated keyword, or alias', (query, id) => {
    expect(ids(query)[0]).toBe(id)
  })

  it('matches all tokens across names and keywords, including bilingual and partial inputs', () => {
    expect(ids('open 文件夹')).toContain('kubai-line:folder-open')
    expect(ids('fol opn')).toEqual(['kubai-line:folder-open', 'lucide:folder-open'])
    expect(ids('夹')).toContain('kubai-line:folder')
    expect(ids('folder ＺＺＺＱＱＱ')).toEqual([])
  })

  it('ranks a matching full ID first, before another result in the same collection', () => {
    expect(ids('  ＬＵＣＩＤＥ：ＦＯＬＤＥＲ  ').slice(0, 2)).toEqual([
      'lucide:folder',
      'lucide:folder-open'
    ])
  })

  it('prefers Kun at equal relevance but does not lift weaker matches above exact names', () => {
    expect(ids('search').slice(0, 2)).toEqual(['kubai-line:search', 'lucide:search'])
    expect(ids('folder-open').slice(0, 2)).toEqual(['kubai-line:folder-open', 'lucide:folder-open'])
    expect(ids('复制副本').slice(0, 1)).toEqual(['kubai-line:files'])
    expect(ids('复制').slice(0, 2)).toEqual(['lucide:copy', 'kubai-line:files'])
  })

  it('limits matches to a requested collection', () => {
    expect(ids('lucide:find')).toEqual(['lucide:search'])
    expect(searchDesignIcons(entries, 'kubai-line:')).toEqual(kubaiIcons)
  })

  it('returns a fresh list in input order for blank queries and no matches for punctuation-only queries', () => {
    for (const query of ['', ' \t\n ']) {
      const results = searchDesignIcons(entries, query)
      expect(results).toEqual(entries)
      expect(results).not.toBe(entries)
    }
    expect(ids('?!')).toEqual([])
    expect(searchDesignIcons([], 'search')).toEqual([])
  })
})
