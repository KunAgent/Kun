// Build first: node scripts/build-typography-playground.mjs
// Run with the repo's Electron. No app preload, network, chat session or approval IPC.
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const profile = mkdtempSync(join(tmpdir(), 'kun-typography-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.dock?.hide()
app.on('quit', () => rmSync(profile, { recursive: true, force: true, maxRetries: 2 }))

async function measure() {
  const one = selector => document.querySelector(selector)
  const all = selector => Array.from(document.querySelectorAll(selector))
  const box = element => element.getBoundingClientRect()
  const wait = async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await document.fonts.ready
  }
  const check = (ok, message) => { if (!ok) throw new Error(`${context}: ${message}`) }
  const selectSample = async index => {
    all('nav .ds-sidebar-tree-row button')[index].click()
    await wait()
  }
  const headings = { H2: [28, 10], H3: [24, 8], H4: [21.25, 8.5] }
  const results = { approvalAndSummary: 0, headingPairs: 0, settings: 0 }
  let context = 'startup'
  await wait()
  for (const dark of [false, true]) {
    if (dark) one('.lab-theme').click()
    for (const zoom of [0.82, 1, 1.4]) {
      const scale = one('select[aria-label="界面缩放"]')
      scale.value = String(zoom)
      scale.dispatchEvent(new Event('change', { bubbles: true }))
      await selectSample(1)
      const state = `${dark ? 'dark' : 'light'}, zoom ${zoom}`
      context = state
      check(document.documentElement.dataset.theme === (dark ? 'dark' : 'light'), 'theme')
      check(Math.abs(Number(getComputedStyle(one('.lab-stage')).zoom) - zoom) < 0.001, 'zoom')
      const row = one('[data-work-meta-row]')
      const outcome = one('[data-work-outcomes]')
      const time = one('[data-work-duration]')
      const card = one('.ds-interrupt-card')
      const list = one('#lab-scopes') || one('[role="listbox"]')
      const scopes = all('.ds-approval-scope')
      check(scopes.length === 2 && row.ariaExpanded === 'false', 'missing stress cases')
      for (const width of [320, 360, 440, 560, 688]) {
        context = `${state}, ${width}px`
        one('.lab-chat').style.cssText = `width:${width}px;padding-inline:0`
        card.dataset.compact = String(width <= 360)
        await wait()
        check(row.offsetWidth === width && card.offsetWidth === width, 'container width')
        check(outcome.textContent === '1 项失败' && box(outcome).width > 0 &&
          outcome.scrollWidth <= outcome.clientWidth + 1 && box(outcome).right <= box(row).right &&
          box(outcome).right <= box(one('[data-work-activity]')).left, 'outcome clipped or out of order')
        check((time.offsetWidth <= 1) === (width <= 416), `unexpected duration width ${time.offsetWidth}`)
        for (const [i, name] of ['translation/', 'transcript/'].entries()) {
          const el = scopes[i]
          check(el.textContent === `src/renderer/src/components/chat/${name}` && el.querySelector('strong')?.textContent === name,
            `ambiguous scope ${el.textContent}`)
          check(el.scrollWidth <= el.clientWidth + 1 && box(el).width > 0 && box(el).right <= box(card).right,
            `scope overflow ${name}`)
        }
        const path = one('.ds-chat-answer p code')
        const end = box(path.parentElement).right
        const overhang = (Math.max(...Array.from(path.getClientRects(), r => r.right)) - end) / zoom
        check(overhang < 1, `inline path exceeds column by ${overhang.toFixed(2)}px`)
        results.approvalAndSummary++
      }
      // Force the option list to scroll. Virtual focus should follow the arrows, not move the page.
      card.style.maxHeight = '205px'
      list.focus({ preventScroll: true })
      const pageY = scrollY
      for (let i = 1; i <= 3; i++) {
        list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
        await wait()
        const current = document.getElementById(list.getAttribute('aria-activedescendant'))
        check(current?.dataset.interruptOption === String(i) && document.activeElement === list && scrollY === pageY,
          'keyboard selection lost focus or scrolled page')
        check(box(current).bottom <= box(one('.ds-interrupt-card-body')).bottom + 1, 'selected option not visible')
      }
      await selectSample(2)
      const play = one('.lab-play')
      const gap = (a, b) => (box(b).top - box(a).bottom) / zoom
      const near = (actual, expected) => check(Math.abs(actual - expected) < 0.1, `expected ${expected}px, measured ${actual}px`)
      for (const mode of ['passive', 'stream']) {
        if (mode === 'stream') {
          play.focus({ preventScroll: true })
          play.click()
          await wait()
        }
        const blocks = all('.ds-chat-answer :is(.ds-passive-markdown, .space-y-4) > *')
        for (const [tag, [above, below]] of Object.entries(headings)) {
          context = `${state}, ${mode}, ${tag}`
          const i = blocks.findLastIndex(b => b.tagName === tag)
          check(i > 0 && blocks[i + 1]?.tagName === 'P', 'missing heading or paragraph')
          near(gap(blocks[i - 1], blocks[i]), above)
          near(gap(blocks[i], blocks[i + 1]), below)
          if (tag === 'H2') near(gap(blocks[i + 1], blocks[i + 2]), 14)
          results.headingPairs++
        }
        const command = all('.ds-chat-answer p code').at(-1)
        check(command.textContent.includes('pnpm  --filter') && getComputedStyle(command).whiteSpace === 'break-spaces', 'lost command spaces')
      }
      const tail = () => all('.ds-chat-answer p').at(-1)
      const anchor = () => box(one('.ds-chat-answer h2')).top
      const before = anchor()
      check(getComputedStyle(tail()).textWrap !== 'pretty', 'live text rebalanced')
      for (let i = 0; i < 60 && one('[data-timeline-block-id="live-assistant"]'); i++) {
        await new Promise(resolve => setTimeout(resolve, 50))
        check(Math.abs(anchor() - before) < 1 && document.activeElement === play, 'reading position or focus moved')
      }
      check(tail().textContent.endsWith('是否与原文一致。') && getComputedStyle(tail()).textWrap === 'pretty', 'tail did not settle')
      all('[aria-label="场景"] button')[1].click()
      await wait()
      context = `${state}, settings`
      const toggle = all('[role="switch"]')[1]
      const child = one('.ds-settings-reveal')
      const pos = box(toggle)
      check(box(one('.ds-settings-reveal .ds-setting-row-label')).left > box(one('.ds-setting-row-label')).left,
        'missing dependency indent')
      toggle.focus({ preventScroll: true })
      toggle.click()
      await wait()
      await Promise.all(child.getAnimations().map(a => a.finished))
      check(child.inert && child.offsetHeight === 0 && document.activeElement === toggle &&
        Math.abs(box(toggle).top - pos.top) < 1 && Math.abs(box(toggle).right - pos.right) < 1, 'unstable parent switch')
      results.settings++
    }
  }
  return results
}

const timeout = setTimeout(() => { console.error('Typography fixture timed out'); app.exit(1) }, 60000)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1800, height: 940,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  await win.loadFile(join(__dirname, '../out/typography/index.html'))
  const result = await win.webContents.executeJavaScript(`(${measure.toString()})().catch(error => ({ error: error.message }))`)
  if (result.error) throw new Error(result.error)
  console.log(process.platform, process.versions.electron, 'PASS', result)
  clearTimeout(timeout)
  app.quit()
}).catch(error => { console.error(error.message); app.exit(1) })
