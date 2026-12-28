import { describe, expect, it } from 'vitest'
import { mergePaperSearchResults, runPaperSearch } from './paper-search.js'

const feed = '<feed><entry><id>https://arxiv.org/abs/2401.12345v2</id><title>Graph Search</title><published>2024-01-01</published></entry></feed>'

describe('paper search by identifier', () => {
  it.each(['arXiv:2401.12345v2', 'https://arxiv.org/pdf/2401.12345v2.pdf#page=4', 'https://doi.org/10.48550/arXiv.2401.12345'])(
    'routes %s through the selected arXiv identifier endpoint, respecting year bounds', async (query) => {
      const calls: string[] = []
      const fetch = async (url: string) => { calls.push(url); return new Response(feed) }
      const result = await runPaperSearch({ query, sources: ['arxiv'], yearFrom: 2024 }, { fetch })
      expect(calls).toEqual(['https://export.arxiv.org/api/query?id_list=2401.12345'])
      expect(result.hits).toMatchObject([{ key: 'arxiv:2401.12345', pdfUrl: 'https://arxiv.org/pdf/2401.12345' }])
      expect((await runPaperSearch({ query, sources: ['arxiv'], yearTo: 2023 }, { fetch })).hits).toEqual([])
    })

  it('merges direct DOI lookups without submitting the pasted link to keyword sources', async () => {
    const calls: URL[] = []
    const query = 'https://doi.org/10.1234/Graph.X?from=library'
    const doi = '10.1234/graph.x'
    const title = 'Graph Search'
    const result = await runPaperSearch({ query, sources: ['arxiv', 'venues', 'openalex', 'semantic_scholar', 'crossref'] }, {
      fetch: async (raw) => {
        const url = new URL(raw)
        calls.push(url)
        if (url.host === 'api.openalex.org') return Response.json({ results: [{ doi, display_name: title }, { doi: '10.1234/other', display_name: 'Unrelated' }] })
        if (url.host === 'api.crossref.org') return Response.json({ message: { items: [{ DOI: doi, title: [title] }] } })
        return Response.json({ title, externalIds: { DOI: doi }, openAccessPdf: { url: 'https://example.org/a.pdf' } })
      }
    })
    expect(calls).toHaveLength(3)
    expect(calls.find((u) => u.host === 'api.openalex.org')?.searchParams.get('filter')).toBe(`doi:https://doi.org/${doi}`)
    expect(calls.find((u) => u.host === 'api.crossref.org')?.searchParams.get('filter')).toBe(`doi:${doi}`)
    expect(calls.find((u) => u.host === 'api.semanticscholar.org')?.pathname).toContain(encodeURIComponent(`DOI:${doi}`))
    expect(result.hits).toMatchObject([{ key: `doi:${doi}`, pdfUrl: 'https://example.org/a.pdf', sources: ['openalex', 'semantic_scholar', 'crossref'] }])
  })

  it('keeps distinct works with matching titles separate even through the fuzzy pass', () => {
    const title = 'A Survey of Graph Search'
    const results = mergePaperSearchResults([
      { source: 'openalex', hits: [{ title, authors: [], doi: '10.1234/a' }] },
      { source: 'crossref', hits: [{ title, authors: [], doi: '10.1234/b' }] },
      { source: 'semantic_scholar', hits: [{ title: 'Survey of Graph Search', authors: [], doi: '10.1234/c' }] }
    ])
    expect(results.map((hit) => hit.key).sort()).toEqual(['doi:10.1234/a', 'doi:10.1234/b', 'doi:10.1234/c'])
  })

  it('keeps ordinary topic searches intact and treats a missing S2 paper as an empty result', async () => {
    const calls: string[] = []
    const fetch = async (url: string) => { calls.push(url); return new Response(null, { status: 404 }) }
    const result = await runPaperSearch({ query: 'doi: 10.1234/example', sources: ['semantic_scholar'] }, { fetch })
    expect(result.sources[0].error).toBeUndefined()
    expect(result.hits).toEqual([])
    await runPaperSearch({ query: 'papers citing 2401.12345', sources: ['semantic_scholar'] }, { fetch })
    expect(calls[1]).toContain('/paper/search?')
  })
})
