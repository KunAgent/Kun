// @vitest-environment jsdom
import { act, createElement } from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRoot, type Root } from 'react-dom/client'
import { createInstance, type i18n } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WhatsNewDialog, { type WhatsNewDestination } from './WhatsNewDialog'
import { loadWhatsNewContent, releaseNotesLanguage, type WhatsNewContent } from './whats-new-content'

const stylesDirectory = dirname(fileURLToPath(import.meta.url))
const baseStyles = readFileSync(join(stylesDirectory, 'whats-new.css'), 'utf8')
const workbenchStyles = readFileSync(join(stylesDirectory, 'whats-new-workbench.css'), 'utf8')
const researchStyles = readFileSync(join(stylesDirectory, 'whats-new-research.css'), 'utf8')
const studioStyles = readFileSync(join(stylesDirectory, 'whats-new-studio.css'), 'utf8')

const localeFiles = import.meta.glob<Record<string, string>>('../../locales/*/common/whats-new.json', {
  eager: true,
  import: 'default'
})
const resources = Object.fromEntries(Object.entries(localeFiles).map(([path, common]) => [
  path.match(/locales\/([^/]+)\//)![1], { common }
]))

// Render real preset and toolbar labels without mixing nested app resources into the release-key checks.
const previewLabels = import.meta.glob<Record<string, unknown>>([
  '../../locales/*/common/composer-queue.json',
  '../../locales/*/common/shell-workflow.json',
  '../../locales/*/common/design-canvas-chrome.json',
  '../../locales/*/common/guided-tours.json'
], {
  eager: true,
  import: 'default'
})
const dialogResources = Object.fromEntries(Object.entries(resources).map(([language, { common }]) => {
  const labels = Object.entries(previewLabels).filter(([path]) => path.includes(`/locales/${language}/`))
  return [language, { common: Object.assign({}, ...labels.map(([, fragment]) => fragment), common) }]
}))

let host: HTMLDivElement
let root: Root
let translations: i18n
let mounted: boolean
const onClose = vi.fn()
const onNavigate = vi.fn<(destination: WhatsNewDestination) => void>()
const openExternal = vi.fn()
const scrollIntoView = vi.fn()
const previousScrollIntoView = HTMLElement.prototype.scrollIntoView

async function render(content: WhatsNewContent): Promise<void> {
  await act(async () => {
    root.render(createElement(I18nextProvider, { i18n: translations },
      createElement(WhatsNewDialog, { content, onClose, onNavigate })))
  })
}

function button(selector: string): HTMLButtonElement {
  const element = host.querySelector<HTMLButtonElement>(selector)
  expect(element).not.toBeNull()
  return element!
}

async function click(selector: string): Promise<void> {
  await act(async () => { button(selector).click() })
}

async function release(version = '0.4.4', previousVersion = '0.4.3'): Promise<WhatsNewContent> {
  return loadWhatsNewContent({ version, previousVersion, changelogUrl: 'https://example.com/changelog' },
    releaseNotesLanguage(translations.language))
}

beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { openExternal })
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
  HTMLElement.prototype.scrollIntoView = scrollIntoView
  document.body.innerHTML = '<button id="previous-focus">Open</button>'
  document.getElementById('previous-focus')!.focus()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  mounted = true
  translations = createInstance()
  await translations.init({ lng: 'zh', fallbackLng: 'en', defaultNS: 'common', resources: dialogResources, interpolation: { escapeValue: false } })
})

afterEach(async () => {
  if (mounted) await act(async () => { root.unmount() })
  host.remove()
  HTMLElement.prototype.scrollIntoView = previousScrollIntoView
  vi.unstubAllGlobals()
})

describe('release-driven announcement deck', () => {
  const notes = `# Kun 0.4.12
## 新功能
- **其他**：归档到全部更新。
- **对话分组**：把相关对话放在一起。
  1. **新建分组**：打开侧栏菜单。
  2. 把对话拖入分组。
- **标签**：按标签筛选。完整的标签说明。
- **筛选**：查找最近的对话。
- **导出**：导出备份。
  1. 选择文件夹。
## 修复与改进
- **滚动**：长列表滚动更顺畅。
---
## English
### Features
- **Other**: See all updates.
- **Chat groups**: Keep chats together.
  1. **Create a group**: Open the sidebar menu.
  2. Drag a chat into the group.
- **Labels**: Filter by label.
- **Filters**: Find recent chats.
- **Export**: Save a backup.
  1. Choose a folder.
### Fixes and improvements
- **Scrolling**: Smoother scrolling.`

  const next = '.kun-wn-pager button:last-child'
  const play = '.kun-wn-play'
  const finishStep = '.kun-wn-steps .kun-wn-finish'
  const opened = '.kun-wn-log-item > button[aria-expanded="true"]'
  const fromFeed = (releaseNotes: string, version = '1.0.0') => loadWhatsNewContent(
    { version, releaseNotes, changelogUrl: 'https://example.com/news' }, 'en', {}
  )

  it.each(Object.keys(resources))('uses the new notes, illustrations, steps and original detail rows in %s', async language => {
    await translations.changeLanguage(language)
    const copy = resources[language].common
    const content = await loadWhatsNewContent(
      { version: 'v0.4.12', previousVersion: '0.4.10', changelogUrl: 'https://example.com/news' },
      releaseNotesLanguage(language), {
        'release/release-v0.4.12.md': async () => notes,
        'release/release-v0.4.11.md': async () => '- **Earlier**: Old note.'
      }, {}
    )
    await render(content)
    const [other, groups, labels, filters, extra] = content.current!.features
    expect(host.querySelector('[data-release-layout="deck"][data-whats-new-dialog="skipped"]')).not.toBeNull()
    expect(host.querySelector('[data-whats-new-action], [data-whats-new-drive], [data-pick]')).toBeNull()
    expect(host.querySelector('h2')?.textContent).toBe(language === 'zh' ? '对话分组' : 'Chat groups')
    expect(host.querySelector('.kun-wn-caption p')?.textContent).toBe(groups.body)
    expect(host.querySelector('.kun-wn-visual .wnv-mascot')).not.toBeNull()
    expect(host.querySelectorAll('.kun-wn-back-card')).toHaveLength(2)
    expect(button(play).textContent).toBe(copy.whatsNewDeckDemo)
    await click(play)
    expect(host.querySelector('h2')?.textContent).toBe(groups.steps![0].title)
    expect(host.querySelector('.kun-wn-steps p')?.textContent).toBe(groups.steps![0].body)
    await click(finishStep)
    expect(host.querySelector('.kun-wn-steps p')?.textContent).toBe(groups.steps![1].body)
    expect(button(finishStep).textContent).toBe(copy.whatsNewDeckEnd)
    await click(finishStep)
    expect(document.activeElement).toBe(button(play))
    await click(next)
    expect(host.querySelector('h2')?.textContent).toBe(labels.title)
    expect(button(play).textContent).toBe(copy.whatsNewDeckDetails)
    await click(play)
    expect(button(opened).textContent).toContain(labels.title)
    expect(host.querySelector('.kun-wn-log-item > :not([hidden])[id]')?.textContent).toContain(labels.body)
    expect(host.querySelectorAll('.kun-wn-log-item')).toHaveLength(5)
    expect(host.querySelector('.kun-wn-log-item:first-child')?.textContent).toContain(other.title)
    expect(host.querySelector('.kun-wn-log-item:first-child .kun-wn-jump')).toBeNull()
    expect(host.querySelectorAll('.kun-wn-log-item .kun-wn-jump')).toHaveLength(3)
    expect(button('.kun-wn-older button').textContent).toContain('0.4.11')
    await click('.kun-wn-log-item:nth-child(5) > button')
    expect(host.querySelector('.kun-wn-log-item:nth-child(5) li')?.textContent).toContain(extra.steps![0].body)
    await click('.kun-wn-log-item:nth-child(4) > button')
    await click('.kun-wn-log-item:nth-child(4) .kun-wn-jump')
    expect(host.querySelector('h2')?.textContent).toBe(filters.title)
    expect(button(next).disabled).toBe(true)
    expect(host.querySelector('.kun-wn-page-number')?.textContent).toBe('3 / 3')
    expect(host.textContent).not.toMatch(/whatsNew|guidedTour|KunDive|scheduledSend\.|{{/)
    expect(onNavigate).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    ['zh', ['无限画布', '参数化 3D 建模', 'Swarm 并行任务']],
    ['en', ['Infinite Canvas', 'Parametric 3D modeling', 'Parallel tasks with Swarm']]
  ] as const)('shows the bundled 0.4.12 covers and walkthroughs in %s', async (language, titles) => {
    await translations.changeLanguage(language)
    const content = await release('v0.4.12', '0.4.10')
    expect(content.older.map(item => item.version)).toEqual(['0.4.11'])
    expect(content.current?.intro).toContain('0.4.12')
    expect(content.current?.features).toHaveLength(13)
    expect(content.current?.fixes).toHaveLength(7)
    await render(content)
    for (const [index, title] of titles.entries()) {
      if (index) await click(next)
      const card = content.current!.features[index]
      expect(host.querySelector('h2')?.textContent).toBe(title)
      expect(host.querySelector('.kun-wn-caption p')?.textContent).toBe(card.body)
      expect(host.querySelector('.wnv-release-image')?.getAttribute('src')).toContain(`/v0.4.12/${index + 1}.webp`)
      expect(card.steps).toHaveLength(3)
      await click(play)
      for (const step of card.steps!) {
        expect(host.querySelector('h2')?.textContent).toBe(step.title)
        expect(host.querySelector('.kun-wn-steps p')?.textContent).toBe(step.body)
        await click(finishStep)
      }
    }
    expect(openExternal).not.toHaveBeenCalled()
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it.each(['zh', 'en'] as const)('only shows bundled previews for this version, slot and language (%s)', async language => {
    const notice = { version: 'v0.4.12', changelogUrl: '', releaseNotes: notes }
    const artwork = {
      'release/previews/v0.4.12/1.zh.webp': 'cover-zh.webp',
      'release/previews/v0.4.12/1.png': 'cover.png',
      'release/previews/v0.4.12/1-1.png': 'step.png',
      'release/previews/v0.4.12/1-1.en.png': 'step-en.png',
      'release/previews/v0.4.11/1-2.png': 'older.png',
      'release/previews/v0.4.12/3-1.svg': 'unsafe.svg',
      'release/previews/v0.4.12/4.png': 'extra.png'
    }
    const content = await loadWhatsNewContent(notice, language, { 'release/release-v0.4.12.md': async () => notes }, artwork)
    const cover = language === 'zh' ? 'cover-zh.webp' : 'cover.png'
    const step = language === 'en' ? 'step-en.png' : 'step.png'
    expect(content.previews).toEqual({ 1: cover, '1-1': step })
    await render(content)
    const image = () => host.querySelector<HTMLImageElement>('.wnv-release-image')
    expect(image()?.getAttribute('src')).toBe(cover)
    await click(play)
    expect(image()?.getAttribute('src')).toBe(step)
    await act(async () => { image()!.dispatchEvent(new Event('error')) })
    expect(host.querySelector('.wnv-release-row[data-current] b')?.textContent).toBe(content.current!.features[1].steps![0].title)
    await click(finishStep)
    expect(image()).toBeNull()
    expect(host.querySelector('.wnv-release-row[data-current] b')?.textContent).toBe(content.current!.features[1].steps![1].body)
    await click(finishStep)
    expect(image()?.getAttribute('src')).toBe(cover)
    await click(next)
    expect(image()).toBeNull()
    expect(host.querySelector('.wnv-mascot')).not.toBeNull()
    expect((await loadWhatsNewContent(notice, language, {}, artwork)).previews).toBeUndefined()
  })

  it('supports one card, local-only previews of any length, and no commands from feed notes', async () => {
    await render(await fromFeed(`- **One change**: [Read more](https://example.com/notes) <b>only text</b>
  1. A
  2. B
  3. C
  4. D`))
    expect(host.querySelector('.kun-wn-pager, .kun-wn-back-card, [data-whats-new-action], a')).toBeNull()
    expect(host.querySelector('.kun-wn-caption p')?.textContent).toBe('Read more <b>only text</b>')
    expect(host.querySelector('.kun-wn-page-number')?.textContent).toBe('1 / 1')
    await click(play)
    for (const body of ['A', 'B', 'C', 'D']) {
      expect(host.querySelector('.kun-wn-steps p')?.textContent).toBe(body)
      await click(finishStep)
    }
    await click('.kun-wn-finish')
    expect(onClose).toHaveBeenCalledOnce()
    expect(openExternal).not.toHaveBeenCalled()
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('uses both untitled bullets and resets the page on the next version', async () => {
    await render(await fromFeed('### Features\n- First item.\n- Second item.', 'v0.5.0'))
    expect(host.querySelectorAll('.kun-wn-back-card')).toHaveLength(1)
    await click(next)
    expect(host.querySelector('.kun-wn-caption p')?.textContent).toBe('Second item.')
    await render(await fromFeed('- **Something new**: Just one.'))
    expect(host.querySelector('h2')?.textContent).toBe('Something new')
    expect(host.querySelector('.kun-wn-page-number')?.textContent).toBe('1 / 1')
  })

  it('labels maintenance notes honestly and never invents features or empty tabs', async () => {
    await render(await fromFeed('## Fixes\n- **Recovery**: Faster recovery.\n### Build information\n- Commit: 0123456'))
    expect(host.querySelector('h2')?.textContent).toBe('Recovery')
    await click(play)
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(1)
    expect(button('[role="tab"]').textContent).toContain(resources.zh.common.whatsNewFixes)
    expect(host.textContent).not.toContain('Commit:')
    await click('.kun-wn-log-item .kun-wn-jump')
    expect(host.querySelector('h2')?.textContent).toBe('Recovery')
    await render(await fromFeed('### Build information\n- Commit: 0123456'))
    expect(host.querySelector('[data-whats-new-dialog="missing"]')).not.toBeNull()
    await render(await fromFeed('Release intro only.'))
    expect(host.textContent).toContain('Release intro only.')
    expect(host.querySelector('.kun-wn-stack')).toBeNull()
  })
})

describe('0.4.11 update announcement', () => {
  const next = '.kun-wn-pager button:last-child'
  const prev = '.kun-wn-pager button:first-child'
  const all = '[data-whats-new-all]'
  const play = '.kun-wn-play'
  const stepNext = '.kun-wn-steps .kun-wn-finish'

  async function press(key: string, target = document.activeElement!, options: KeyboardEventInit = {}): Promise<void> {
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }))
    })
  }

  it.each(['zh', 'en', 'hi', 'ja', 'ko', 'ru', 'th'])('shows one localized card at a time and all notes in %s', async (language) => {
    vi.stubGlobal('kunGui', { openExternal, platform: 'linux' })
    await translations.changeLanguage(language)
    const content = await release('v0.4.11', '0.4.10')
    await render(content)
    const copy = resources[language].common
    expect(host.querySelector('[data-whats-new-dialog="release"][data-release-layout="drive"]')).not.toBeNull()
    expect(button('[data-whats-new-primary]')).toBe(document.activeElement)
    expect(button(prev).disabled).toBe(true)
    const titles = [copy.whatsNewDriveKundiveTitle, copy.whatsNewDriveScheduleTitle, copy.whatsNewDriveRemoteTitle]
    for (const [index, title] of titles.entries()) {
      if (index) await click(next)
      expect(host.querySelectorAll('[data-whats-new-feature]')).toHaveLength(1)
      expect(host.querySelectorAll('.kun-wn-back-card')).toHaveLength(2 - index)
      expect(host.querySelector('.kun-wn-page-number')?.textContent).toBe(`${index + 1} / 3`)
      expect(host.querySelector('h2')?.textContent).toBe(title)
      expect(host.querySelector('.kun-wn-visual [aria-hidden="true"] .wnv-mascot')).not.toBeNull()
      expect(host.querySelectorAll('[role="combobox"]')).toHaveLength(index ? 1 : 2)
      expect(host.textContent).not.toMatch(/whatsNew|scheduledSend\.|canvasDevice|guidedTour|designExport|<\w+\/>|{{/)
      expect(button(play).textContent).toBe(copy.whatsNewDeckDemo)
      if (index === 0) {
        expect(host.textContent).toContain(copy.whatsNewDriveKundivePlatforms)
        expect(host.querySelector('[data-whats-new-action="kundive"]')).toBeNull()
      } else if (index === 1) {
        expect(button('[data-whats-new-action="scheduled-send"]').textContent).toContain(copy.whatsNewDriveScheduleAction)
      } else {
        expect(button('[data-whats-new-action="remote-center"]').textContent).toContain(copy.whatsNewDriveRemoteAction)
      }
    }
    expect(button(next).disabled).toBe(true)
    await click(all)
    expect(host.querySelector('.kun-wn-pager')).toBeNull()
    expect(host.querySelectorAll('.kun-wn-log-item')).toHaveLength(8)
    for (const item of content.current!.features) expect(host.textContent).toContain(item.title)
    await click('[role="tab"]:last-child')
    expect(host.querySelectorAll('.kun-wn-log-item')).toHaveLength(6)
    for (const item of content.current!.fixes) expect(host.textContent).toContain(item.title)
    await click('.kun-wn-full-log')
    expect(openExternal).toHaveBeenCalledWith(content.changelogUrl)
    await click('.kun-wn-return')
    expect(document.activeElement).toBe(button(all))
    expect(host.querySelector('h2')?.textContent).toBe(titles[2])
    await click('.kun-wn-finish')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each(['win32', 'darwin'])('routes all three desktop card actions on %s and dismisses the dialog', async (platform) => {
    vi.stubGlobal('kunGui', { openExternal, platform })
    await render(await release('0.4.11', '0.4.10'))
    for (const destination of ['kundive', 'scheduled-send', 'remote-center'] as const) {
      if (destination !== 'kundive') await click(next)
      await click(`[data-whats-new-action="${destination}"]`)
      expect(onNavigate).toHaveBeenLastCalledWith(destination)
    }
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('keeps desktop-only actions out of a remote Windows session but still allows previews', async () => {
    vi.stubGlobal('kunGui', { openExternal, platform: 'win32', isRemoteWeb: true })
    await render(await release('0.4.11', '0.4.10'))
    expect(host.querySelector('[data-whats-new-action="kundive"]')).toBeNull()
    expect(host.textContent).toContain(resources.zh.common.whatsNewDriveKundivePlatforms)
    await click(next)
    await click(next)
    expect(host.querySelector('[data-whats-new-action="remote-center"]')).toBeNull()
    await click(play)
    expect(host.querySelector('[data-page="3"][data-step="1"]')).not.toBeNull()
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('changes the illustrations and preserves each selection, without opening a tool or sending anything', async () => {
    await render(await release('0.4.11', '0.4.10'))
    const pick = async (name: string, value: number): Promise<void> => {
      const selector = `[data-pick="${name}"]`
      await click(selector)
      expect(button(selector).getAttribute('aria-expanded')).toBe('true')
      await click(`[role="option"]:nth-of-type(${value + 1})`)
      expect(button(selector).getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(button(selector))
    }
    await pick('input', 1)
    expect(host.querySelector('.wnv-audio')).toBeNull()
    await pick('mode', 1)
    expect(host.querySelector('.wnv-rehearsal')?.textContent).toBe(resources.zh.common.whatsNewDeckStep)
    await click(next)
    await pick('time', 3)
    expect(host.querySelector('.wnv-slot[data-on]')?.textContent).toBe(button('[data-pick="time"]').textContent)
    await click(next)
    await pick('device', 1)
    expect(host.querySelector('[data-device="phone"]')).not.toBeNull()
    await click(prev)
    expect(host.querySelector('[data-time="3"]')).not.toBeNull()
    await click(prev)
    expect(button('[data-pick="input"]').textContent).toBe(resources.zh.common.whatsNewDeckText)
    expect(onNavigate).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('keeps focus and Escape scoped to the picker, walkthrough, tabs and dialog in that order', async () => {
    await render(await release('0.4.11', '0.4.10'))
    await click('[data-pick="input"]')
    await press('ArrowDown')
    await press('Escape')
    expect(host.querySelector('[role="listbox"]')).toBeNull()
    expect(host.querySelector('[data-input="voice"]')).not.toBeNull()
    await click('[data-pick="input"]')
    await press('End')
    await press('Enter')
    expect(host.querySelector('[data-input="text"]')).not.toBeNull()
    await click(play)
    expect(document.activeElement).toBe(button(stepNext))
    await press('ArrowRight')
    expect(host.textContent).toContain(resources.zh.common.whatsNewDeckTypeTip)
    await press('Escape')
    expect(document.activeElement).toBe(button(play))
    await press('PageDown')
    expect(host.querySelector('[data-page="2"]')).not.toBeNull()
    await click(all)
    expect(document.activeElement).toBe(button('.kun-wn-return'))
    await press('End', button('[role="tab"]'))
    expect(button('[role="tab"]:last-child').getAttribute('aria-selected')).toBe('true')
    await press('Escape')
    expect(document.activeElement).toBe(button(all))
    expect(host.querySelector('[data-page="2"]')).not.toBeNull()
    await click(all)
    await click('.kun-wn-log-item:nth-child(3) > button')
    await click('.kun-wn-log-item:nth-child(3) .kun-wn-jump')
    expect(host.querySelector('[data-page="3"]')).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    await press('Escape')
    expect(onClose).toHaveBeenCalledOnce()
    await act(async () => { root.unmount() })
    mounted = false
    expect(document.activeElement?.id).toBe('previous-focus')
  })

  it('steps through each read-only preview and returns to the same card', async () => {
    await render(await release('0.4.11', '0.4.10'))
    for (const page of [1, 2, 3]) {
      if (page > 1) await click(next)
      await click(play)
      for (const step of [1, 2, 3]) {
        expect(host.querySelector(`[data-page="${page}"][data-step="${step}"]`)).not.toBeNull()
        expect(host.querySelector('.kun-wn-pager')).toBeNull()
        expect(host.textContent).not.toMatch(/whatsNew|guidedTour|scheduledSend\.|{{/)
        await click(stepNext)
      }
      expect(document.activeElement).toBe(button(play))
    }
    expect(onNavigate).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('ignores repeat/modified keys and trackpad momentum, and lets small windows scroll', async () => {
    await render(await release('0.4.11', '0.4.10'))
    const surface = host.querySelector<HTMLElement>('.kun-wn-deck-scroll')!
    const wheel = (): void => { surface.dispatchEvent(new WheelEvent('wheel', { deltaY: 89, bubbles: true })) }
    await press('ArrowDown', surface, { repeat: true })
    await press('ArrowDown', surface, { ctrlKey: true })
    Object.defineProperty(surface, 'scrollHeight', { configurable: true, value: 1000 })
    await act(async () => { wheel() })
    expect(host.querySelector('[data-page="1"]')).not.toBeNull()
    Object.defineProperty(surface, 'scrollHeight', { value: 0 })
    await act(async () => { wheel(); wheel() })
    expect(host.querySelector('[data-page="2"]')).not.toBeNull()
  })

  it('shows skipped releases separately and falls back for incomplete feed notes', async () => {
    await render(await release('0.4.11', '0.4.9'))
    expect(host.querySelector('[data-release-layout="drive"][data-whats-new-dialog="skipped"]')).not.toBeNull()
    await click(all)
    expect(button('.kun-wn-older button').textContent).toContain('0.4.10')
    await click('.kun-wn-older button')
    expect(host.querySelector('.kun-wn-older .kun-wn-fix-list li')).not.toBeNull()
    await render({
      version: '0.4.11', older: [], changelogUrl: '',
      current: { version: '0.4.11', intro: '', features: [{ title: 'Single item', body: 'Short note.' }], fixes: [] }
    })
    expect(host.querySelector('[data-release-layout]')).toBeNull()
    expect(host.querySelector('[data-whats-new-drive]')).toBeNull()
    expect(host.querySelector('.kun-wn-highlights')?.textContent).toContain('Single item')
  })

  it('does not apply the drive layout to earlier releases', async () => {
    await render(await release('0.4.10', '0.4.9'))
    expect(host.querySelector('[data-release-layout="drive"]')).toBeNull()
    expect(host.querySelector('[data-whats-new-drive]')).toBeNull()
  })
})

describe('0.4.10 update announcement', () => {
  it.each(['zh', 'en', 'hi', 'ja', 'ko', 'ru', 'th'])('renders localized studio previews, jump actions, and remaining features in %s', async (language) => {
    await translations.changeLanguage(language)
    const content = await release('v0.4.10', '0.4.9')
    await render(content)
    const copy = resources[language].common
    expect(host.querySelector('[data-whats-new-dialog="release"]')).not.toBeNull()
    expect(host.querySelector('[data-release-layout="studio"]')).not.toBeNull()
    expect(host.querySelector('[data-whats-new-studio]')).not.toBeNull()
    expect(host.querySelector('h2')?.textContent).toBe(copy.whatsNewStudioTitle)
    expect(host.textContent).toContain(copy.whatsNewStudioKunTitle)
    expect(host.textContent).toContain(copy.whatsNewStudioSourcesBody)
    expect(host.textContent).toContain(copy.whatsNewStudioSimulatorBody)
    expect(host.querySelectorAll('.kun-wn-preview[aria-hidden="true"]')).toHaveLength(3)
    expect(host.querySelector('.kun-wn-intro')).toBeNull()
    expect(host.textContent).not.toContain('whatsNewStudio')
    expect(button('[data-whats-new-primary]')).toBe(document.activeElement)

    const disclosure = button('[data-whats-new-more-features]')
    const list = document.getElementById(disclosure.getAttribute('aria-controls')!)!
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(disclosure.querySelector('.kun-wn-count')?.textContent).toBe('5')
    expect(disclosure.querySelectorAll('.kun-wn-more-pill')).toHaveLength(3)
    expect(list.hidden).toBe(true)
    await click('[data-whats-new-more-features]')
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(disclosure.querySelector('.kun-wn-more-preview')).toBeNull()
    expect(list.hidden).toBe(false)
    const additionalTitles = [...list.querySelectorAll('strong')].map((element) => element.textContent)
    expect(additionalTitles).toEqual(content.current?.features.slice(3).map((item) => item.title))
    await click('[data-whats-new-fixes]')
    expect(host.querySelectorAll('.kun-wn-fixes .kun-wn-fix-list > li')).toHaveLength(6)
  })

  it('routes card actions to Kun chat, model sources, and Code workbench while dismissing the dialog', async () => {
    const content = await release('0.4.10', '0.4.9')
    for (const destination of ['kun-chat', 'model-sources', 'code-simulator'] as const) {
      await render(content)
      await click(`[data-whats-new-action="${destination}"]`)
      expect(onNavigate).toHaveBeenLastCalledWith(destination)
    }
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('keeps skipped 0.4.9 notes separate, preserves compact fix labels, and falls back on incomplete feed notes', async () => {
    const style = document.createElement('style')
    style.textContent = `${baseStyles}\n${workbenchStyles}\n${researchStyles}\n${studioStyles}`
    document.head.append(style)
    try {
      await render(await release('0.4.10', '0.4.8'))
      expect(host.querySelector('[data-release-layout="studio"][data-whats-new-dialog="skipped"]')).not.toBeNull()
      expect(button('.kun-wn-older button').textContent).toContain('0.4.9')
      const fixesLabel = host.querySelector<HTMLElement>('.kun-wn-fixes .kun-wn-disclosure-label')!
      expect(getComputedStyle(fixesLabel).flexGrow).toBe('0')
    } finally {
      style.remove()
    }
    await render({
      version: '0.4.10', older: [], changelogUrl: '',
      current: { version: '0.4.10', intro: '', features: [{ title: 'Single item', body: 'Short note.' }], fixes: [] }
    })
    expect(host.querySelector('[data-release-layout]')).toBeNull()
    expect(host.querySelector('[data-whats-new-studio]')).toBeNull()
    expect(host.querySelector('.kun-wn-highlights')?.textContent).toContain('Single item')
  })

  it('does not apply the studio layout to earlier releases', async () => {
    await render(await release('0.4.9', '0.4.8'))
    expect(host.querySelector('[data-release-layout="studio"]')).toBeNull()
    expect(host.querySelector('[data-whats-new-studio]')).toBeNull()
  })
})

describe('0.4.9 update announcement', () => {
  it.each(Object.keys(resources))('renders the planning layout with bundled release copy in %s', async (language) => {
    await translations.changeLanguage(language)
    const content = await release('v0.4.9', '0.4.8')
    await render(content)
    const dialog = host.querySelector('[data-release-layout="planning"]')!
    expect(dialog.getAttribute('data-whats-new-dialog')).toBe('release')
    expect(dialog.querySelector('h2')?.textContent).toBe(resources[language].common.whatsNewPlanningTitle)
    expect(dialog.querySelector('.kun-wn-planning-intro')?.textContent).toBe(content.current?.intro)
    expect(dialog.querySelector('.kun-wn-planning-preview')?.getAttribute('aria-hidden')).toBe('true')
    expect([...dialog.querySelectorAll('.kun-wn-highlight-title')].map((item) => item.textContent))
      .toEqual(content.current?.features.slice(0, 3).map((item) => item.title))
    expect(dialog.querySelector('.kun-wn-older')).toBeNull()
    expect(button('[data-whats-new-primary]')).toBe(document.activeElement)
  })

  it('keeps additional features, fixes, and skipped versions independently expandable', async () => {
    vi.mocked(window.matchMedia).mockReturnValue({ matches: true } as MediaQueryList)
    const content = await release('0.4.9', '0.4.7')
    await render(content)
    expect(host.querySelector('[data-release-layout="planning"][data-whats-new-dialog="skipped"]')).not.toBeNull()
    const features = '[data-whats-new-more-features]'
    const fixes = '[data-whats-new-fixes]'
    const controls = (selector: string) => document.getElementById(button(selector).getAttribute('aria-controls')!)!
    expect(controls(features).hidden).toBe(true)
    expect(controls(fixes).hidden).toBe(true)
    await click(features)
    expect(controls(features).querySelectorAll('li')).toHaveLength(4)
    expect(controls(features).textContent).toContain('HTML 同步到手机')
    await click(fixes)
    expect(controls(fixes).querySelectorAll('li')).toHaveLength(4)
    expect(controls(fixes).textContent).toContain('远程桌面连接')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' })
    const history = '.kun-wn-older button'
    expect(button(history).textContent).toContain('0.4.8')
    await click(history)
    expect(button(history).getAttribute('aria-expanded')).toBe('true')
    expect(button(features).getAttribute('aria-expanded')).toBe('true')
    expect(button(fixes).getAttribute('aria-expanded')).toBe('true')
    await click(fixes)
    expect(controls(fixes).hidden).toBe(true)
    await click('.kun-wn-link')
    expect(openExternal).toHaveBeenCalledWith(content.changelogUrl)
    expect(onClose).not.toHaveBeenCalled()
    await click('[data-whats-new-primary]')
    expect(onClose).toHaveBeenCalledOnce()
  })
})

describe('0.4.7 update announcement', () => {
  it.each(['zh', 'en', 'hi', 'ja', 'ko', 'ru', 'th'])('renders localized everyday previews, jump actions, and remaining features in %s', async (language) => {
    await translations.changeLanguage(language)
    const content = await release('v0.4.7', '0.4.6')
    await render(content)
    const copy = resources[language].common
    expect(host.querySelector('[data-whats-new-dialog="release"]')).not.toBeNull()
    expect(host.querySelector('[data-release-layout="everyday"]')).not.toBeNull()
    expect(host.querySelector('[data-whats-new-everyday]')).not.toBeNull()
    expect(host.querySelector('h2')?.textContent).toBe(copy.whatsNewEverydayTitle)
    expect(host.textContent).toContain(copy.whatsNewEverydayDailyTitle)
    expect(host.textContent).toContain(copy.whatsNewEverydayWidgetsBody)
    expect(host.textContent).toContain(copy.whatsNewEverydayPhoneBody)
    expect(host.querySelectorAll('.kun-wn-preview[aria-hidden="true"]')).toHaveLength(3)
    expect(host.querySelector('.kun-wn-intro')).toBeNull()
    expect(host.textContent).not.toContain('whatsNewEveryday')
    expect(button('[data-whats-new-primary]')).toBe(document.activeElement)

    const disclosure = button('[data-whats-new-more-features]')
    const list = document.getElementById(disclosure.getAttribute('aria-controls')!)!
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(disclosure.querySelector('.kun-wn-count')?.textContent).toBe('5')
    expect(disclosure.querySelectorAll('.kun-wn-more-pill')).toHaveLength(3)
    expect(list.hidden).toBe(true)
    await click('[data-whats-new-more-features]')
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(disclosure.querySelector('.kun-wn-more-preview')).toBeNull()
    expect(list.hidden).toBe(false)
    const additionalTitles = [...list.querySelectorAll('strong')].map((element) => element.textContent)
    expect(additionalTitles).toEqual(content.current?.features.slice(3).map((item) => item.title))
    await click('[data-whats-new-fixes]')
    expect(host.querySelectorAll('.kun-wn-fixes .kun-wn-fix-list > li')).toHaveLength(6)
  })

  it('routes card actions to daily notes, widget apps, and phone link while dismissing the dialog', async () => {
    const content = await release('0.4.7', '0.4.6')
    for (const destination of ['daily-notes', 'widget-apps', 'phone-link'] as const) {
      await render(content)
      await click(`[data-whats-new-action="${destination}"]`)
      expect(onNavigate).toHaveBeenLastCalledWith(destination)
    }
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('keeps skipped 0.4.6 notes separate and falls back cleanly on incomplete feed notes', async () => {
    await render(await release('0.4.7', '0.4.5'))
    expect(host.querySelector('[data-whats-new-dialog="skipped"]')).not.toBeNull()
    expect(button('.kun-wn-older button').textContent).toContain('0.4.6')
    await render({
      version: '0.4.7', older: [], changelogUrl: '',
      current: { version: '0.4.7', intro: '', features: [{ title: 'Single item', body: 'Short note.' }], fixes: [] }
    })
    expect(host.querySelector('[data-release-layout]')).toBeNull()
    expect(host.querySelector('[data-whats-new-everyday]')).toBeNull()
    expect(host.querySelector('.kun-wn-highlights')?.textContent).toContain('Single item')
  })

  it('does not apply the everyday layout to earlier releases', async () => {
    await render(await release('0.4.6', '0.4.5'))
    expect(host.querySelector('[data-release-layout="everyday"]')).toBeNull()
    expect(host.querySelector('[data-whats-new-everyday]')).toBeNull()
  })
})

describe('0.4.6 update announcement', () => {
  it.each(['zh', 'en', 'hi', 'ja', 'ko', 'ru', 'th'])('renders localized research previews, jump actions, and remaining features in %s', async (language) => {
    await translations.changeLanguage(language)
    const content = await release('v0.4.6', '0.4.5')
    await render(content)
    const copy = resources[language].common
    expect(host.querySelector('[data-whats-new-dialog="release"]')).not.toBeNull()
    expect(host.querySelector('[data-release-layout="research"]')).not.toBeNull()
    expect(host.querySelector('[data-whats-new-research]')).not.toBeNull()
    expect(host.querySelector('h2')?.textContent).toBe(copy.whatsNewResearchTitle)
    expect(host.textContent).toContain(copy.whatsNewResearchNotebookTitle)
    expect(host.textContent).toContain(copy.whatsNewResearchLatexBody)
    expect(host.textContent).toContain(copy.whatsNewResearchQuotaBody)
    expect(host.querySelectorAll('.kun-wn-preview[aria-hidden="true"]')).toHaveLength(3)
    expect(host.querySelector('.kun-wn-intro')).toBeNull()
    expect(host.textContent).not.toContain('whatsNewResearch')
    expect(button('[data-whats-new-primary]')).toBe(document.activeElement)

    const disclosure = button('[data-whats-new-more-features]')
    const list = document.getElementById(disclosure.getAttribute('aria-controls')!)!
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(disclosure.querySelector('.kun-wn-count')?.textContent).toBe('5')
    expect(disclosure.querySelectorAll('.kun-wn-more-pill')).toHaveLength(3)
    expect(list.hidden).toBe(true)
    await click('[data-whats-new-more-features]')
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(disclosure.querySelector('.kun-wn-more-preview')).toBeNull()
    expect(list.hidden).toBe(false)
    const additionalTitles = [...list.querySelectorAll('strong')].map((element) => element.textContent)
    expect(additionalTitles).toEqual(content.current?.features.slice(3).map((item) => item.title))
    await click('[data-whats-new-fixes]')
    expect(host.querySelectorAll('.kun-wn-fixes .kun-wn-fix-list > li')).toHaveLength(6)
  })

  it('routes card actions to Notebook, Work, and Agent settings while dismissing the dialog', async () => {
    const content = await release('0.4.6', '0.4.5')
    for (const destination of ['notebook', 'latex', 'agents'] as const) {
      await render(content)
      await click(`[data-whats-new-action="${destination}"]`)
      expect(onNavigate).toHaveBeenLastCalledWith(destination)
    }
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('keeps skipped 0.4.5 notes separate and falls back cleanly on incomplete feed notes', async () => {
    const style = document.createElement('style')
    style.textContent = `${baseStyles}\n${workbenchStyles}\n${researchStyles}`
    document.head.append(style)
    try {
      await render(await release('0.4.6', '0.4.4'))
      expect(host.querySelector('[data-whats-new-dialog="skipped"]')).not.toBeNull()
      expect(button('.kun-wn-older button').textContent).toContain('0.4.5')
      const fixesLabel = host.querySelector<HTMLElement>('.kun-wn-fixes .kun-wn-disclosure-label')!
      expect(getComputedStyle(fixesLabel).flexGrow).toBe('0')
    } finally {
      style.remove()
    }
    await render({
      version: '0.4.6', older: [], changelogUrl: '',
      current: { version: '0.4.6', intro: '', features: [{ title: 'Single item', body: 'Short note.' }], fixes: [] }
    })
    expect(host.querySelector('[data-release-layout]')).toBeNull()
    expect(host.querySelector('.kun-wn-highlights')?.textContent).toContain('Single item')
  })
})

describe('0.4.5 update announcement', () => {
  it.each(['zh', 'en', 'hi', 'ja', 'ko', 'ru', 'th'])('shows current highlights and all additional features in %s', async (language) => {
    await translations.changeLanguage(language)
    const content = await release('v0.4.5', '0.4.4')
    await render(content)
    expect(host.querySelector('[data-whats-new-dialog="release"]')).not.toBeNull()
    expect(host.querySelector('[data-release-layout]')).toBeNull()
    expect(host.querySelector('[data-whats-new-workbench]')).toBeNull()
    expect(host.querySelector('h2')?.textContent).toContain('0.4.5')
    const titles = [...host.querySelectorAll('.kun-wn-highlight-title')].map((element) => element.textContent)
    expect(titles).toEqual(content.current?.features.slice(0, 3).map((item) => item.title))
    const disclosure = button('[data-whats-new-more-features]')
    const list = document.getElementById(disclosure.getAttribute('aria-controls')!)!
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(disclosure.querySelector('.kun-wn-count')?.textContent).toBe('5')
    expect(list.hidden).toBe(true)
    await click('[data-whats-new-more-features]')
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(list.hidden).toBe(false)
    const additionalTitles = [...list.querySelectorAll('strong')].map((element) => element.textContent)
    expect(additionalTitles).toEqual(content.current?.features.slice(3).map((item) => item.title))
    expect([...titles, ...additionalTitles]).toHaveLength(8)
    await click('[data-whats-new-more-features]')
    expect(list.hidden).toBe(true)
    await click('[data-whats-new-fixes]')
    expect(host.querySelectorAll('.kun-wn-fixes .kun-wn-fix-list > li')).toHaveLength(6)
  })

  it('keeps earlier releases separate and the changelog and dismiss actions working', async () => {
    await render(await release('0.4.5', '0.4.3'))
    expect(host.querySelector('[data-whats-new-dialog="skipped"]')).not.toBeNull()
    expect(button('.kun-wn-older button').textContent).toContain('0.4.4')
    await click('.kun-wn-older button')
    expect(host.querySelector('.kun-wn-older .kun-wn-fix-list')?.textContent).toContain('Work')
    await click('.kun-wn-link')
    expect(openExternal).toHaveBeenCalledWith('https://example.com/changelog')
    await click('[data-whats-new-primary]')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('0.4.4 update announcement', () => {
  it.each(['zh', 'en', 'hi', 'ja', 'ko', 'ru', 'th'])('renders localized release previews in %s', async (language) => {
    await translations.changeLanguage(language)
    await render(await release('v0.4.4'))
    const copy = resources[language].common
    expect(host.querySelector('[data-release-layout="workbench"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-whats-new-feature]')).toHaveLength(3)
    expect(host.querySelector('h2')?.textContent).toBe(copy.whatsNewWorkbenchTitle)
    expect(host.textContent).toContain(copy.whatsNewWorkbenchWorkTitle)
    expect(host.textContent).toContain(copy.whatsNewWorkbenchDesignBody)
    expect(host.textContent).toContain(copy.whatsNewWorkbenchReportBody)
    expect(host.querySelectorAll('.kun-wn-preview[aria-hidden="true"]')).toHaveLength(3)
    expect(host.querySelector('.kun-wn-intro')).toBeNull()
    expect(host.textContent).not.toContain('whatsNewWorkbench')
    expect(button('[data-whats-new-primary]')).toBe(document.activeElement)
  })

  it('ships the same translation keys in all supported languages', () => {
    const expected = Object.keys(resources.en.common).sort()
    for (const { common } of Object.values(resources)) {
      expect(Object.keys(common).sort()).toEqual(expected)
      for (const value of Object.values(common)) expect(value.trim()).not.toBe('')
    }
  })

  it('expands all eight fixes with a labelled disclosure and respects reduced motion', async () => {
    vi.mocked(window.matchMedia).mockReturnValue({ matches: true } as MediaQueryList)
    await render(await release())
    expect(button('[data-whats-new-fixes]').getAttribute('aria-expanded')).toBe('false')
    await click('[data-whats-new-fixes]')
    const disclosure = button('[data-whats-new-fixes]')
    const list = document.getElementById(disclosure.getAttribute('aria-controls')!)
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(list?.querySelectorAll(':scope > li')).toHaveLength(8)
    expect(list?.textContent).toContain('OAuth')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' })
    await click('[data-whats-new-fixes]')
    expect(host.querySelector('.kun-wn-fixes .kun-wn-fix-list')).toBeNull()
  })

  it('keeps skipped versions expandable without mixing them into the current fixes', async () => {
    await render(await release('0.4.4', '0.4.2'))
    expect(host.querySelector('[data-whats-new-dialog="skipped"]')).not.toBeNull()
    const history = button('.kun-wn-older button')
    expect(history.textContent).toContain('0.4.3')
    await act(async () => { history.click() })
    expect(history.getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelector('.kun-wn-older .kun-wn-fix-list')?.textContent).toContain('MiniMax-M3.1-Flash')
    expect(host.querySelector('.kun-wn-fixes .kun-wn-fix-list')).toBeNull()
  })

  it('keeps historical summaries shrinkable while the current fix label stays compact', async () => {
    const style = document.createElement('style')
    style.textContent = `${baseStyles}\n${workbenchStyles}`
    document.head.append(style)
    try {
      await render(await release('0.4.4', '0.4.2'))
      const history = host.querySelector<HTMLElement>('.kun-wn-older-preview')!
      const fixes = host.querySelector<HTMLElement>('.kun-wn-fixes .kun-wn-disclosure-label')!
      expect(getComputedStyle(history).flexGrow).toBe('1')
      expect(getComputedStyle(fixes).flexGrow).toBe('0')
    } finally {
      style.remove()
    }
  })

  it('preserves primary, close, Escape, backdrop, and external-link actions', async () => {
    await render(await release())
    await click('.kun-wn-link')
    expect(openExternal).toHaveBeenCalledWith('https://example.com/changelog')
    expect(onClose).not.toHaveBeenCalled()
    await click('[data-whats-new-primary]')
    await click('.kun-wn-x')
    await act(async () => { host.querySelector('section')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    await act(async () => { host.querySelector<HTMLDivElement>('.kun-wn-scrim')!.click() })
    expect(onClose).toHaveBeenCalledTimes(4)
  })

  it('traps keyboard focus and restores the original control after closing', async () => {
    await render(await release())
    const first = button('.kun-wn-x')
    const last = button('[data-whats-new-primary]')
    await act(async () => {
      last.focus()
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(first)
    await act(async () => {
      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(last)
    await act(async () => { root.unmount() })
    mounted = false
    expect(document.activeElement?.id).toBe('previous-focus')
  })

  it('keeps missing notes non-blocking and opens the changelog from the fallback', async () => {
    await render({ version: '0.4.4', current: null, older: [], changelogUrl: 'https://example.com/fallback' })
    expect(host.querySelector('[data-whats-new-dialog="missing"]')).not.toBeNull()
    expect(host.querySelector('h2')?.textContent).toBe(resources.zh.common.whatsNewMissingTitle)
    expect(host.querySelector('[data-whats-new-workbench]')).toBeNull()
    await click('.kun-wn-secondary')
    expect(onClose).toHaveBeenCalledTimes(1)
    await click('.kun-wn-primary')
    expect(openExternal).toHaveBeenCalledWith('https://example.com/fallback')
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('leaves patch-only releases compact with their fixes visible', async () => {
    await render({
      version: '0.4.5', older: [], changelogUrl: '',
      current: { version: '0.4.5', intro: '', features: [], fixes: [{ title: 'Recovery', body: 'Recover interrupted work.' }] }
    })
    expect(host.querySelector('[data-whats-new-dialog="patch"]')).not.toBeNull()
    expect(host.querySelector('[data-release-layout]')).toBeNull()
    expect(host.querySelector('.kun-wn-fix-list')?.textContent).toContain('Recovery')
  })

  it('does not apply the workbench layout to earlier releases or incomplete feed notes', async () => {
    await render(await release('0.4.3', '0.4.2'))
    expect(host.querySelector('[data-release-layout]')).toBeNull()
    expect(host.querySelector('.kun-wn-highlights')).not.toBeNull()
    await render({
      version: '0.4.4', older: [], changelogUrl: '',
      current: { version: '0.4.4', intro: '', features: [{ title: 'Small update', body: 'A small change.' }], fixes: [] }
    })
    expect(host.querySelector('[data-release-layout]')).toBeNull()
    expect(host.querySelector('.kun-wn-highlights')?.textContent).toContain('Small update')
  })
})
