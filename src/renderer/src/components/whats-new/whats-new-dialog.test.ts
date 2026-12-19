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
const driveStyles = readFileSync(join(stylesDirectory, 'whats-new-drive.css'), 'utf8')

const localeFiles = import.meta.glob<Record<string, string>>('../../locales/*/common/whats-new.json', {
  eager: true,
  import: 'default'
})
const resources = Object.fromEntries(Object.entries(localeFiles).map(([path, common]) => [
  path.match(/locales\/([^/]+)\//)![1], { common }
]))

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
  await translations.init({ lng: 'zh', fallbackLng: 'en', defaultNS: 'common', resources, interpolation: { escapeValue: false } })
})

afterEach(async () => {
  if (mounted) await act(async () => { root.unmount() })
  host.remove()
  HTMLElement.prototype.scrollIntoView = previousScrollIntoView
  vi.unstubAllGlobals()
})

describe('0.4.11 update announcement', () => {
  it.each(['zh', 'en', 'hi', 'ja', 'ko', 'ru', 'th'])('renders localized drive previews and supported Linux actions in %s', async (language) => {
    vi.stubGlobal('kunGui', { openExternal, platform: 'linux' })
    await translations.changeLanguage(language)
    const content = await release('v0.4.11', '0.4.10')
    await render(content)
    const copy = resources[language].common
    expect(host.querySelector('[data-whats-new-dialog="release"]')).not.toBeNull()
    expect(host.querySelector('[data-release-layout="drive"]')).not.toBeNull()
    expect(host.querySelector('[data-whats-new-drive]')).not.toBeNull()
    expect(host.querySelector('h2')?.textContent).toBe(copy.whatsNewDriveTitle)
    expect(host.textContent).toContain(copy.whatsNewDriveKundiveTitle)
    expect(host.textContent).toContain(copy.whatsNewDriveKundivePlatforms)
    expect(host.querySelector('[data-whats-new-action="kundive"]')).toBeNull()
    expect(button('[data-whats-new-action="scheduled-send"]').textContent).toContain(copy.whatsNewDriveScheduleAction)
    expect(button('[data-whats-new-action="remote-center"]').textContent).toContain(copy.whatsNewDriveRemoteAction)
    expect(host.textContent).toContain(copy.whatsNewDriveScheduleBody)
    expect(host.textContent).toContain(copy.whatsNewDriveRemoteBody)
    expect(host.querySelectorAll('.kun-wn-preview[aria-hidden="true"]')).toHaveLength(3)
    expect(host.querySelector('.kun-wn-intro')).toBeNull()
    expect(host.textContent).not.toContain('whatsNewDrive')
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

  it.each(['win32', 'darwin'])('routes all three desktop card actions on %s while dismissing the dialog', async (platform) => {
    vi.stubGlobal('kunGui', { openExternal, platform })
    const content = await release('0.4.11', '0.4.10')
    for (const destination of ['kundive', 'scheduled-send', 'remote-center'] as const) {
      await render(content)
      await click(`[data-whats-new-action="${destination}"]`)
      expect(onNavigate).toHaveBeenLastCalledWith(destination)
    }
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('does not offer local KunDive from a remote Windows session', async () => {
    vi.stubGlobal('kunGui', { openExternal, platform: 'win32', isRemoteWeb: true })
    await render(await release('0.4.11', '0.4.10'))
    expect(host.querySelector('[data-whats-new-feature="kundive"] button')).toBeNull()
    expect(host.textContent).toContain(resources.zh.common.whatsNewDriveKundivePlatforms)
  })

  it('keeps skipped 0.4.10 notes separate, preserves compact fix labels, and falls back on incomplete feed notes', async () => {
    const style = document.createElement('style')
    style.textContent = `${baseStyles}\n${workbenchStyles}\n${researchStyles}\n${driveStyles}`
    document.head.append(style)
    try {
      await render(await release('0.4.11', '0.4.9'))
      expect(host.querySelector('[data-release-layout="drive"][data-whats-new-dialog="skipped"]')).not.toBeNull()
      expect(button('.kun-wn-older button').textContent).toContain('0.4.10')
      const fixesLabel = host.querySelector<HTMLElement>('.kun-wn-fixes .kun-wn-disclosure-label')!
      expect(getComputedStyle(fixesLabel).flexGrow).toBe('0')
    } finally {
      style.remove()
    }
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
