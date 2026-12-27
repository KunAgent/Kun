import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// KUN_COMPOSER_EVIDENCE=dist/assistant-actions node scripts/smoke-composer-scaled-controls.mjs --electron --actions-only
// The measurements and synthetic phases below run only in the isolated smoke renderer.
function installProbe() {
  const fixture = window.actionsFixture
  const stage = document.querySelector('main')
  const row = stage.querySelector('[data-assistant-action-row]')
  const group = row.querySelector('[data-assistant-action-buttons]')
  const next = stage.querySelector('[data-timeline-block-id="next"]')
  const box = el => {
    const { left, top, right, bottom } = el.getBoundingClientRect()
    return [left, top, right, bottom]
  }
  const at = width => { stage.style.width = `${width / Number(getComputedStyle(document.body).zoom)}px` }
  const buttons = () => [...group.querySelectorAll(':scope > button, :scope > details > summary, :scope > .ds-reading-toggle > button')]
    .filter(el => el.getClientRects().length)
  const lines = () => {
    const centers = []
    for (const el of group.children) {
      const { y, width, height } = el.getBoundingClientRect()
      const center = y + height / 2
      if (width && centers.every(c => Math.abs(c - center) > 1)) centers.push(center)
    }
    return centers.length
  }
  function widths() {
    // Find the first extra line encountered when narrowing this actual locale/font.
    let lo = 240, hi = 780
    at(hi)
    const wide = lines()
    at(lo)
    if (lines() === wide) throw Error('No wrapping threshold found')
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2)
      at(mid)
      if (lines() === wide) hi = mid
      else lo = mid
    }
    return [...new Set([320, 440, 560, 760, lo, hi])]
  }
  function measure(width, baseline) {
    at(width)
    const rect = box(row)
    const controls = {}
    // Mobile intentionally extends copy/more's hit target 6px with ::after.
    // Chromium counts its right edge in both button and group scrollWidth.
    const touchInset = stage.classList.contains('kun-mobile-app') ? 6 : 0
    for (const button of buttons()) {
      const name = button.closest('[data-assistant-action]')?.dataset.assistantAction ?? 'options'
      const bounds = box(button)
      if (touchInset) {
        const after = getComputedStyle(button, '::after')
        const hit = document.elementFromPoint((bounds[0] + bounds[2]) / 2, bounds[1] - touchInset + 1)
        if (after.right !== `-${touchInset}px` || !button.contains(hit)) throw Error(`Missing ${name} touch target`)
      }
      if (name in controls || bounds[0] < rect[0] - 1 || bounds[2] > rect[2] + 1 ||
          bounds[1] < rect[1] - 1 || bounds[3] > rect[3] + 1 || button.scrollWidth > button.clientWidth + touchInset + 1) {
        throw Error(`Overflow or duplicate: ${name} at ${width}: ${bounds} in ${rect}, ${button.scrollWidth}/${button.clientWidth}`)
      }
      const [l, t, r, b] = baseline?.controls[name] || bounds
      const hit = document.elementFromPoint((l + r) / 2, (t + b) / 2)
      if (!button.contains(hit)) throw Error(`${name} at ${width} hit ${hit?.outerHTML.slice(0, 120)}`)
      controls[name] = bounds
    }
    if (Math.abs(rect[2] - rect[0] - width) > 1 || group.scrollWidth > group.clientWidth + touchInset + 1) {
      throw Error(`Invalid test width ${width}: ${rect}`)
    }
    return { width, controls, row: rect, lines: lines(), next: box(next)[1] }
  }
  const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()))
  async function matrix() {
    const { speech, tracks, key, setBusy, finish, label } = fixture
    const speak = row.querySelector('[data-speak-state]')
    const copy = row.querySelector('[data-copy-state]')
    const translation = row.querySelector('[data-assistant-action="translation"]')
    const samples = []
    const sizes = widths()
    speak.focus({ preventScroll: true })
    const sample = async (state, selector) => {
      await frame()
      if (selector && !row.querySelector(selector)) throw Error(`${state}: missing ${selector}`)
      if (document.activeElement !== speak) throw Error(`${state}: lost focus`)
      const active = !['idle', 'error'].includes(speak.dataset.speakState)
      if (speak.disabled || speak.innerText.trim() !== label(active ? 'speakStop' : 'speakAnswer')) {
        throw Error(`${state}: unexpected Speak label ${speak.innerText}`)
      }
      samples.push({ state, layouts: sizes.map((width, i) => measure(width, samples[0]?.layouts[i])) })
    }
    await sample('idle', '[data-copy-state="idle"]')
    setBusy('rollback'); await sample('rollback', '[data-assistant-action="rollback"][aria-busy=true]')
    setBusy('fork'); await sample('fork', '[data-assistant-action="fork"][aria-busy=true]')
    setBusy(''); speech.start('answer'); await sample('preparing', '[data-speak-state=preparing]')
    speech.setPhase('downloading'); fixture.download(32)
    await sample('downloading', '[data-speak-state=downloading]')
    speech.setDownload(null); speech.setPhase('synthesizing')
    await sample('synthesizing', '[data-speak-state=synthesizing]')
    speech.setPhase('speaking')
    for (const spoken of [9, 10]) {
      speech.setProgress({ spoken, total: 12 })
      await sample(`playing-${spoken}`, '[data-speak-state=speaking]')
    }
    tracks.addKey(key); await sample('ready')
    tracks.clearKeys(); speech.reset(); await sample('stopped', '[data-speak-state=idle]')
    speech.fail('speakFailed', 'answer'); await sample('speech-error', '[data-speak-state=error]')
    speech.clearError()
    translation.click(); await sample('translation-pending', '.ds-reading-toggle [aria-pressed]')
    if (translation.ariaLabel !== label('chatTr.cancel')) throw Error(`Expected cancel, got ${translation.ariaLabel}`)
    finish('translation', { ok: false, code: 'failed' })
    await sample('translation-error', '[data-assistant-action=translation][aria-description]')
    translation.click(); await sample('translation-retry')
    translation.click(); await sample('translation-cancel')
    if (translation.ariaLabel !== label('chatTr.bilingual')) throw Error('Translation did not reset')
    copy.click(); await sample('copy-pending', '[data-copy-state=pending]')
    finish('copy', false); await sample('copy-error', '[data-copy-state=error]')
    copy.click(); finish('copy', true); await sample('copy-success', '[data-copy-state=success]')
    at(440)
    return samples
  }
  Object.assign(fixture, { measure, at, matrix, download(percent) {
    fixture.speech.setDownload({ asset: 'voice', label: 'Amy', downloadedBytes: 33554432,
      totalBytes: percent === undefined ? undefined : 104857600, percent: percent ?? 95 })
  } })
}

function compare(baseline, current, context, allowProse = false) {
  const dy = allowProse ? current.row[1] - baseline.row[1] : 0
  const diff = (a, b) => Math.max(...a.map((value, i) => Math.abs(b[i] - value - (i % 2 ? dy : 0))))
  assert.deepEqual(Object.keys(current.controls), Object.keys(baseline.controls), context)
  assert.equal(current.lines, baseline.lines, `${context}: wrapped`)
  const edges = Object.keys(baseline.controls).map(key => diff(baseline.controls[key], current.controls[key]))
  const delta = Math.max(...edges, diff(baseline.row, current.row), Math.abs(current.next - baseline.next - dy))
  assert.ok(delta <= 1, `${context}: drift ${delta} CSS px: ${JSON.stringify({ baseline, current })}`)
  return delta
}

export async function exerciseAssistantActions({ page, url, evidence, measurements }) {
  page.setDefaultTimeout(10000)
  await page.goto(url, { waitUntil: 'commit' })
  const row = page.locator('[data-assistant-action-row]')
  const action = name => row.locator(`[data-assistant-action="${name}"]`)
  const speak = action('speak')
  const copy = action('copy')
  const summary = action('export').locator('summary')
  const menu = row.getByRole('menu')
  const track = menu.locator('[data-speak-track-state]')
  const card = page.locator('[data-toast-id=speak]')
  const bar = card.getByRole('progressbar')
  await row.waitFor({ timeout: 90000 })
  await speak.waitFor()
  await action('translation').waitFor()
  await page.locator('.ds-chat-answer p').first().waitFor()
  await page.evaluate(installProbe)
  const env = await page.evaluate(() => ({ ua: navigator.userAgent, dpr: devicePixelRatio,
    viewport: [innerWidth, innerHeight], locales: window.actionsFixture.locales }))
  console.log(env)
  const control = (name, ...args) => page.evaluate(([name, ...args]) => window.actionsFixture[name](...args), [name, ...args])
  const finish = (name, value) => control('finish', name, value)
  const calls = () => page.evaluate(() => window.actionsFixture.calls)
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const focus = async locator => assert.ok(await locator.evaluate(el => document.activeElement === el), `Focus: ${locator}`)
  const capture = async name => {
    if (!evidence) return
    await page.waitForTimeout(245)
    await page.screenshot({ path: join(evidence, `${name}.png`), scale: 'css' })
  }
  const configure = async (locale, theme, scale, variant = 'full') => {
    await control('setVariant', variant)
    await control('configure', locale, theme, scale)
    await frames()
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme)
    assert.equal(await page.evaluate(() => Number(getComputedStyle(document.body).zoom)), scale)
  }
  const check = async (base, state, allowProse = false) => {
    await frames()
    const current = await control('measure', base.width, base)
    const drift = compare(base, current, state, allowProse)
    measurements.push({ state, drift, ...current })
    return current
  }

  // Reproduce the pre-fix 440px screenshots, with a live, keyboard-operated trigger.
  await configure('zh', 'light', 1, 'standard')
  await control('at', 440)
  await speak.focus()
  const base = await control('measure', 440)
  assert.equal(base.lines, 1)
  await check(base, 'idle'); await capture('idle')
  await page.keyboard.press('Enter')
  await card.waitFor()
  await check(base, 'preparing')
  await focus(speak)
  await page.keyboard.press('Space')
  await card.waitFor({ state: 'hidden' })
  await finish('readiness', { ready: true })
  await check(base, 'early-stop')
  assert.equal((await calls()).syntheses, 0)
  await speak.click()
  await finish('readiness', { ready: false, runtime: { state: 'ready' }, voice: { state: 'missing' } })
  await bar.waitFor()
  await control('download')
  await frames()
  assert.equal(await bar.getAttribute('aria-valuenow'), null)
  assert.ok(!(await card.innerText()).includes('%'))
  await control('download', 32)
  await check(base, 'downloading'); await capture('downloading')
  assert.equal(await bar.getAttribute('aria-valuenow'), '32')
  await row.getByRole('button', { name: '停止', exact: true }).click()
  await card.waitFor({ state: 'hidden' })
  await speak.click()
  await finish('download', { state: 'failed', message: 'Stale failure' })
  await finish('readiness', { ready: true })
  await row.locator('[data-speak-state=synthesizing]').waitFor()
  await check(base, 'synthesizing')
  assert.equal(await bar.count(), 0)
  await card.getByRole('button', { name: '停止' }).click()
  await finish('speech', { ok: false, message: 'Stale synthesis' })
  await card.waitFor({ state: 'hidden' })
  assert.equal((await calls()).cancels, 3)
  await page.evaluate(() => {
    const { speech } = window.actionsFixture
    speech.start('answer'); speech.setPhase('speaking'); speech.setProgress({ spoken: 10, total: 12 })
    document.activeElement.blur()
  })
  await page.mouse.move(4, 4)
  await check(base, 'speaking'); await capture('speaking')
  assert.equal(await row.evaluate(el => getComputedStyle(el).opacity), '1')
  assert.match(await card.innerText(), /10 段/)
  await page.evaluate(() => window.actionsFixture.speech.setRecordingNotice('speakTrackNotSaved'))
  await frames()
  assert.equal(await card.getAttribute('data-toast-tone'), 'running')
  assert.equal(await card.getByRole('button', { name: '停止' }).count(), 1)
  assert.ok((await card.innerText()).includes(await control('label', 'speakTrackNotSaved')))
  // Finish updating the speech card before filling the three newer dock slots.
  await page.evaluate(() => window.actionsFixture.speech.setRecordingNotice(null))
  await card.getByText(/10 段/).waitFor()
  await page.evaluate(() => {
    const { dock } = window.actionsFixture
    for (let i = 0; i < 3; i++) dock.publish({ id: `task-${i}`, tone: 'running', title: `Task ${i}` })
  })
  await card.waitFor({ state: 'hidden' })
  await check(base, 'crowded-dock')
  await speak.click()
  await row.locator('[data-speak-state=idle]').waitFor()
  await page.evaluate(() => {
    const { dock, speech } = window.actionsFixture
    for (let i = 0; i < 3; i++) dock.dismiss(`task-${i}`)
    speech.start('answer'); speech.setPhase('speaking')
  })
  await page.keyboard.press('Tab'); await focus(summary)
  const open = async () => {
    await summary.press('Enter'); await menu.waitFor(); await focus(menu.getByRole('menuitem').first())
    const bounds = await menu.boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= env.viewport[0] && bounds.y >= 0 && bounds.y + bounds.height <= env.viewport[1])
  }
  const close = async () => { await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' }); await focus(summary) }
  await open()
  assert.equal(await menu.getByRole('menuitem').count(), 4)
  await page.evaluate(() => window.actionsFixture.tracks.addKey(window.actionsFixture.key))
  await frames()
  assert.equal(await track.count(), 0, 'Do not insert items under the pointer')
  await close(); await check(base, 'ready'); await capture('ready')
  await open(); await page.keyboard.press('End'); await focus(track); await capture('recording-menu')
  const before = await calls()
  await page.keyboard.press('Enter'); await page.keyboard.press('Enter')
  assert.equal((await calls()).saves, before.saves + 1)
  await finish('save', { ok: false, canceled: true }); await frames()
  assert.equal(await menu.getByRole('alert').count(), 0)
  await track.click(); await finish('save', { ok: false, message: 'Disk full' })
  await menu.getByRole('alert').waitFor()
  await track.click(); await finish('save', { ok: true })
  await menu.locator('[data-speak-track-state=saved]').waitFor()
  assert.equal((await calls()).syntheses, before.syntheses)
  await close(); await speak.click()
  await control('speak', true, 1.2); await open(); assert.equal(await track.count(), 0); await close()
  await control('speak', true); await page.evaluate(() => window.actionsFixture.tracks.clearKeys())
  await open(); await page.keyboard.press('Enter'); await page.keyboard.press('Enter')
  assert.equal((await calls()).exports, before.exports + 1)
  await close(); await check(base, 'exporting')
  await finish('export', { ok: false, canceled: true }); await open()
  assert.equal(await menu.getByRole('alert').count(), 0)
  await page.keyboard.press('Enter'); await finish('export', { ok: false, message: 'Disk full' })
  await menu.getByRole('alert').waitFor(); await capture('export-error')
  await page.keyboard.press('Enter'); await finish('export', { ok: true })
  await menu.waitFor({ state: 'hidden' }); await focus(summary); await check(base, 'exported')
  for (const name of ['rollback', 'fork']) {
    await action(name).press('Enter'); await page.keyboard.press('Space')
    assert.equal((await calls())[name], 1); await focus(action(name))
    await check(base, name); await control('setBusy', '')
  }
  await copy.press('Enter'); await page.keyboard.press('Space')
  assert.equal((await calls()).copies, 1); await focus(copy)
  await finish('copy', false); await check(base, 'copy-error')
  await copy.click(); await finish('copy', true); await check(base, 'copied'); await capture('copied')
  await row.locator('[data-copy-state=idle]').waitFor(); await check(base, 'copy-reset')

  await configure('en', 'dark', 1)
  const full = await control('measure', 560)
  const read = action('translation')
  await read.press('Enter'); await check(full, 'translation-pending')
  await finish('translation', { ok: false, code: 'failed' })
  await row.getByRole('button', { name: 'Retry' }).waitFor()
  await check(full, 'translation-error'); await capture('translation-error')
  await focus(read); await page.keyboard.press('Enter')
  await finish('translation', { ok: true, text: '改动已准备好供你审阅。全部 14 项检查均已通过。' })
  await page.locator('[data-reading-output]').waitFor()
  await focus(read)
  const expanded = await control('measure', 560)
  assert.ok(expanded.row[1] > full.row[1]); compare(full, expanded, 'translated content', true)
  await capture('translation-open')
  await page.getByRole('button', { name: 'Copy translation' }).click()
  await finish('copy', true); await check(expanded, 'translation-copied')
  await read.click(); await check(full, 'translation-closed')
  await control('speak', false); await configure('en', 'light', 1, 'minimal')
  assert.deepEqual(Object.keys((await control('measure', 320)).controls), ['export', 'copy'])
  await control('speak', true); await configure('zh', 'light', 1, 'mobile')
  const mobile = await control('measure', 320)
  assert.deepEqual(Object.keys(mobile.controls), ['copy', 'more'])
  for (const [l, t, r, b] of Object.values(mobile.controls)) assert.ok(r - l >= 32 && b - t >= 32)
  await copy.click(); await finish('copy', true); await check(mobile, 'mobile-copy')
  await action('more').click(); assert.equal(await control('mobileTarget'), 'answer'); await capture('mobile')
  await row.locator('[data-copy-state=idle]').waitFor()
  console.log('Interaction checks PASS')

  let maxDrift = 0, comparisons = 0, scenarios = 0
  for (const locale of env.locales) {
    for (const theme of ['light', 'dark']) for (const scale of [1, 1.4]) {
      await page.emulateMedia({ reducedMotion: scale === 1 ? 'no-preference' : 'reduce' })
      await configure(locale, theme, scale)
      await row.locator('[data-copy-state=idle]').waitFor()
      await control('at', 320)
      await speak.focus()
      if (theme === 'dark' && scale === 1.4) await capture(`${locale}-narrow`)
      if (scale === 1.4) {
        await control('setBusy', 'fork'); await frames()
        assert.equal(await action('fork').locator('svg').evaluate(el => el.getAnimations().length), 0)
        await control('setBusy', '')
      }
      const samples = await control('matrix')
      const [first, ...states] = samples
      for (const [i, baseline] of first.layouts.entries()) {
        const context = `${locale} ${theme} ${scale} ${baseline.width}px`
        assert.equal(Object.keys(baseline.controls).length, 7, context)
        scenarios++
        for (const { state, layouts } of states) {
          maxDrift = Math.max(maxDrift, compare(baseline, layouts[i], `${context}: ${state}`))
          comparisons++
        }
      }
      for (const { state, layouts } of samples) {
        for (const layout of layouts) measurements.push({ locale, theme, scale, state, ...layout })
      }
    }
    console.log(`${locale}: ${comparisons} cumulative comparisons, max drift ${maxDrift}`)
  }
  const result = { ...env, scenarios, comparisons, maxDrift, samples: measurements.length }
  console.log(result)
  if (evidence) await writeFile(join(evidence, 'summary.json'), JSON.stringify(result, null, 2))
}
