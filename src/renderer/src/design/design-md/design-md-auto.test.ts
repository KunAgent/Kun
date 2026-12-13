import { describe, expect, it, vi } from 'vitest'
import rootDesignMd from '../../../../../DESIGN.md?raw'
import { resolveDesignTaskProfileSelection } from '../design-task-profile-input'
import { parseProjectDesignMd, projectDesignMdHash } from './design-md-adapter'

const auto = { outputMedium: 'html', target: 'web', preset: 'none' } as const
const kun = `---
schema_version: 1
project: Kun
single_runtime: kun
palette:
  light: { accent: '#123abc', bg_app: '#fafafa', bg_canvas: '#ffffff', text: '#111111' }
  dark: { accent: '#456def' }
radius:
  alias: { md: 0, lg: 13 }
---
# Colors
Use the project palette.
`

describe('Kun DESIGN.md compatibility in Auto', () => {
  it('locks standard colors and pixel radii from the actual root without consulting settings', async () => {
    const readWorkspaceDefaultPreset = vi.fn(async () => 'geist' as const)
    const resolved = await resolveDesignTaskProfileSelection(auto, '/workspace', {
      readRootDesignMd: async () => ({ ok: true, content: rootDesignMd }),
      readWorkspaceDefaultPreset
    })

    expect(resolved).toMatchObject({
      ...auto,
      presetSource: 'root-design-md',
      styleSnapshot: { sourceName: 'Kun', sourceHash: projectDesignMdHash(rootDesignMd) }
    })
    expect(readWorkspaceDefaultPreset).not.toHaveBeenCalled()
    expect(resolved.styleSnapshot?.truncated).not.toBe(true)
    expect(JSON.parse(resolved.styleSnapshot!.content)).toMatchObject({
      name: 'Kun',
      colors: {
        primary: { hex: '#0088ff' },
        background: { hex: '#f5f7fa' },
        surface: { hex: '#fbfcfe' },
        'on-surface': { hex: '#222222' },
        error: { hex: '#c92a2a' }
      },
      rounded: { md: { value: 8, unit: 'px' }, lg: { value: 12, unit: 'px' }, pill: { value: 9999, unit: 'px' } },
      extensions: { palette: { dark: { accent: '#339cff' } } }
    })
  })

  it('uses source values, keeping the original content, extensions and prose', () => {
    const parsed = parseProjectDesignMd(kun)
    expect(parsed.ok).toBe(true)
    expect(parsed.document).toMatchObject({
      raw: kun,
      sourceHash: projectDesignMdHash(kun),
      colors: { primary: { hex: '#123abc' } },
      rounded: { md: { raw: '0px', value: 0 }, lg: { raw: '13px', value: 13 } },
      extensions: { palette: { dark: { accent: '#456def' } } },
      sections: [{ heading: 'Colors', content: 'Use the project palette.' }]
    })
  })

  it.each([
    ['ordinary missing name', `---\nproject: Other\ncolors: { primary: '#123abc' }\n---`],
    ['another project', kun.replace('project: Kun', 'project: Other')],
    ['unknown schema', kun.replace('schema_version: 1', 'schema_version: 2')],
    ['missing runtime', kun.replace('single_runtime: kun', '')],
    ['missing aliases', kun.replace('alias:', 'other:')],
    ['invalid accent', kun.replace('#123abc', 'not-a-color')],
    ['invalid radius', kun.replace('lg: 13', 'lg: -1')],
    ['unsafe extension', kun.replace('#456def', 'url(secret)')],
    ['truncated', kun, true]
  ] as const)('keeps workspace fallback for %s', async (_, content, truncated?: boolean) => {
    await expect(resolveDesignTaskProfileSelection(auto, '/workspace', {
      readRootDesignMd: async () => ({ ok: true, content, truncated }),
      readWorkspaceDefaultPreset: async () => 'geist'
    })).resolves.toEqual({ ...auto, preset: 'geist', presetSource: 'workspace-default' })
  })

  it('does not override a standard project with Kun metadata', () => {
    const standard = kun.replace('project: Kun', `project: Kun\nname: Site\ncolors: { primary: '#abcdef' }\nrounded: { md: 2rem }`)
    const parsed = parseProjectDesignMd(standard)
    expect(parsed.ok).toBe(true)
    expect(parsed.document?.name).toBe('Site')
    expect(parsed.document?.colors).toEqual({ primary: { raw: '#abcdef', hex: '#abcdef' } })
    expect(parsed.document?.rounded).toEqual({ md: { raw: '2rem', value: 2, unit: 'rem' } })
  })
})
