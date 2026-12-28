// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkPublish } from './WorkPublish'
import { readPublishImage } from './publish-target'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }))

const open = vi.fn()
const read = vi.fn()
const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
const image = 'data:image/png;base64,AA=='

async function render(content: string, activeFilePath: string | null = '/repo/docs/a.md') {
  await act(async () => root.render(createElement(WorkPublish, {
    workspaceRoot: '/repo', activeFilePath,
    documents: [
      { path: '/repo/docs/a.md', relative: 'docs/a.md', content, dirty: true },
      { path: '/repo/b.md', relative: 'b.md', content: 'first\n\n# Chapter', dirty: false }
    ],
    files: new Set(['assets/a b.png', 'ignored.png', 'script.svg']), ignored: new Set(['ignored.png']), onOpen: open
  })))
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { readWorkspaceImage: read })
  read.mockResolvedValue({ ok: true, dataUrl: image })
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('WorkPublish', () => {
  it('renders active drafts as GFM, opens source lines and resolves cross-document navigation', async () => {
    await render('# Active\n\n[chapter](/b.md#chapter)\n\n~~old~~ ![gone](missing.png)\n\n- [x] done\n\n| H |\n|---|\n| cell |')
    expect(container.querySelector('h1')?.textContent).toBe('Active')
    expect(container.querySelector('del')?.textContent).toBe('old')
    expect(container.querySelector('input[disabled][checked]')).toBeTruthy()
    expect(container.querySelector('td')?.textContent).toBe('cell')
    expect(container.textContent).toContain('Unsaved')
    container.querySelector<HTMLButtonElement>('.wp-row')!.click()
    expect(open).toHaveBeenCalledWith('/repo/docs/a.md', 5)
    container.querySelector<HTMLButtonElement>('article button')!.click()
    expect(open).toHaveBeenCalledWith('/repo/b.md', 3)
    await render('# Changed', null)
    expect(container.querySelector('article')).toBeNull()
    expect(container.textContent).not.toContain('No issues found')
    expect(container.querySelector('.wp-group summary')?.textContent).toContain('Unsaved')
    expect(container.textContent).toContain('Open a Markdown file')
  })

  it('passes both endpoints of valid ranges and masks reference secrets in rows and tooltips', async () => {
    const fake = 'sk-' + 'A'.repeat(36)
    await render(`[range](/b.md#L1-L3) [bad](/b.md#L3-L4) [ref][x]\n\n[x]: missing/${fake}`)
    const rows = container.querySelector<HTMLElement>('.wp-checks')!
    expect(rows.textContent).toContain('Possible secret')
    expect(rows.textContent).not.toContain(fake)
    expect(rows.innerHTML).not.toContain(fake)
    const links = container.querySelectorAll<HTMLButtonElement>('article button')
    expect(links).toHaveLength(1)
    links[0].click()
    expect(open).toHaveBeenCalledWith('/repo/b.md', 1, undefined, 3)
  })

  it('never emits remote URLs, raw HTML, scriptable images or active fences', async () => {
    await render([
      '![good](/assets/a%20b.png?v=3) ![ignored](/ignored.png) ![svg](/script.svg)',
      '![external](https://evil.invalid/t.png) ![encoded](%2F%2Fevil.invalid/t.png) ![file](file:///repo/assets/a%20b.png)',
      '![bad](data:image/png;base64,AAAA) ![escape](../../secret.png) ![bad](//evil.invalid/t.png)',
      '[bad](javascript:alert) [external](https://evil.invalid) <https://evil.invalid>', '',
      '<script>alert(1)</script><img src="https://evil.invalid" onerror="alert(1)">', '',
      '<style>body {background:url(https://evil.invalid)}</style>', '',
      '```html', '<iframe src="https://evil.invalid"></iframe>', '```'
    ].join('\n'))
    expect(read).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledWith({ workspaceRoot: '/repo', path: '/repo/assets/a b.png' })
    expect(container.querySelectorAll('[src]')).toHaveLength(1)
    expect(container.querySelector('img')?.getAttribute('src')).toBe(image)
    expect(container.querySelector('pre code')?.textContent).toContain('<iframe')
    expect(container.querySelector('a,[href],script,style,iframe,object,embed,[srcset],[onerror],article button')).toBeNull()
  })

  it('fails closed on IPC errors, non-raster responses and unsafe paths on both platforms', async () => {
    read.mockRejectedValueOnce(new Error('outside_workspace')).mockResolvedValueOnce({ ok: true, dataUrl: 'https://evil.invalid' })
    await expect(readPublishImage('/repo', 'x.png')).resolves.toBeUndefined()
    await expect(readPublishImage('C:/repo/', 'x.png')).resolves.toBeUndefined()
    expect(read).toHaveBeenCalledWith({ workspaceRoot: 'C:/repo/', path: 'C:/repo/x.png' })
    for (const path of ['../x.png', 'a/../b.png', '/x.png', 'x.svg', 'C:/tmp/x.png', 'a\\b.png', '\0.png']) {
      expect(await readPublishImage('/repo', path)).toBeUndefined()
    }
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('keeps late IPC results out of a changed preview', async () => {
    let finish!: (value: unknown) => void
    read.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await render('![pic](../assets/a%20b.png)')
    await render('![pic](https://example.com/pixel)')
    await act(async () => finish({ ok: true, dataUrl: image }))
    expect(container.querySelector('img')).toBeNull()
  })
})
