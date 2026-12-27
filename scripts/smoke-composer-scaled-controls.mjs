import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, _electron } from 'playwright-core'
import { createServer } from 'vite'

// Offline real-component regression; no app build, Kun runtime or credentials.
//   CHROME_PATH=/usr/bin/chromium node scripts/smoke-composer-scaled-controls.mjs
//   node scripts/smoke-composer-scaled-controls.mjs --electron
// Add --reasoning-only to check just the model menu and quick reasoning picker.
// Add --translation-only to exercise offline translation in the real composer and timeline.
// Add --actions-only to check completed answers in the isolated Electron renderer.
// Add --prediction-only to check just next-message suggestions in the desktop composers.
// KUN_COMPOSER_EVIDENCE retains screenshots and JSON measurements.
// KUN_COMPOSER_BASELINE_CSS optionally names the entire pre-fix stylesheet. It is
// served only with --expect-hidden to verify the old failure before the fixed run.
// Browser DPR emulation is Chromium coverage; --electron can run natively on Windows.
const require = createRequire(import.meta.url)
const repository = fileURLToPath(new URL('../', import.meta.url))
const temporary = await mkdtemp(join(tmpdir(), 'kun-scaled-composer-'))
const evidence = process.env.KUN_COMPOSER_EVIDENCE
const baselineCss = process.env.KUN_COMPOSER_BASELINE_CSS
const electronMode = process.argv.includes('--electron')
const reasoningOnly = process.argv.includes('--reasoning-only')
const translationOnly = process.argv.includes('--translation-only')
const actionsOnly = process.argv.includes('--actions-only')
const chatFixture = actionsOnly ? 'AssistantActionsSmokeFixture' : 'FloatingComposerScaledControlsSmokeFixture'
const predictionOnly = process.argv.includes('--prediction-only')
const expectHidden = process.argv.includes('--expect-hidden')
assert.ok(!expectHidden || baselineCss, '--expect-hidden requires KUN_COMPOSER_BASELINE_CSS')
assert.ok(!expectHidden || !reasoningOnly, '--reasoning-only exercises the current picker')
assert.ok(!predictionOnly || (!reasoningOnly && !expectHidden), '--prediction-only exercises the current composer')
if (evidence) await mkdir(evidence, { recursive: true })
let server
let browser
let electron
let page
const measurements = []
const errors = []
try {
  if (electronMode) {
    const main = join(temporary, 'main.cjs')
    await writeFile(main, `
const { app, BrowserWindow } = require('electron')
app.setPath('userData', ${JSON.stringify(join(temporary, 'user-data'))})
app.setPath('appData', ${JSON.stringify(temporary)})
if (!${actionsOnly}) app.commandLine.appendSwitch('force-device-scale-factor', '1.5')
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
app.commandLine.appendSwitch('use-fake-ui-for-media-stream')
app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 820, height: 900, show: true,
    webPreferences: { contextIsolation: true, sandbox: true } })
  window.loadURL('about:blank')
})
app.on('window-all-closed', () => app.quit())
`)
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    electron = await _electron.launch({ executablePath: require('electron'), args: [main], env, chromiumSandbox: true, timeout: 90_000 })
    page = await electron.firstWindow()
  } else if (!process.argv.includes('--serve')) {
    browser = await chromium.launch({ headless: true,
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
    page = await browser.newPage({ viewport: { width: 820, height: 900 }, deviceScaleFactor: 1.5 })
  }
  page?.on('pageerror', error => {
    const detail = error.stack || error.message
    errors.push(detail)
    console.error(detail)
  })
  const phases = expectHidden ? ['baseline'] : ['fixed']
  for (const phase of phases) {
    server = await fixtureServer(phase)
    await server.listen()
    const url = `${server.resolvedUrls.local[0]}__composer`
    if (process.argv.includes('--serve')) {
      console.log(url)
      await new Promise(() => {})
    }
    if (actionsOnly) {
      const { exerciseAssistantActions } = await import('./smoke-assistant-actions.mjs')
      await exerciseAssistantActions({ page, url, evidence, measurements })
      break
    }
    if (translationOnly) {
      const { exerciseChatTranslation } = await import('./smoke-chat-translation.mjs')
      await exerciseChatTranslation({ page, url, resize, evidence, measurements })
      break
    }
    if (predictionOnly) {
      await exercisePrediction(url)
      await exerciseRoomPrediction(url)
      break
    }
    if (phase === 'fixed') {
      await exerciseReasoningSegments(url, 'zh', ['默认', '低', '中', '高', '极高', 'Max', 'Ultra'])
      await exerciseReasoningSegments(url, 'en', ['Default', 'Low', 'Med', 'High', 'X-High', 'Max', 'Ultra'])
      await exerciseReasoningSegments(url, 'zh', ['自动', '低', '中', '高', '极高', 'Max', 'Ultra'], 'kun')
      await exerciseReasoningSegments(url, 'en', ['Auto', 'Low', 'Med', 'High', 'X-High', 'Max', 'Ultra'], 'kun')
      await page.goto(`${url}?variant=reasoning&language=en&effort=persistent`)
      await page.locator('[data-composer-effort-trigger][data-effort-look="persistent"]').click()
      const picker = page.locator('[data-composer-effort-popover]')
      const fill = picker.locator('.ds-composer-effort-fill')
      await picker.locator('.ds-effort-glint').waitFor({ state: 'attached' })
      const bounds = await fill.boundingBox()
      const stop = await picker.locator('[data-effort-stop="persistent"]').boundingBox()
      assert.ok(bounds && stop && Math.abs(bounds.x + bounds.width - stop.x - stop.width / 2) < 1,
        'Persistent should fill to its own stop, not the end of the Ultra track')
      assert.equal(await fill.evaluate(el => getComputedStyle(el).overflow), 'hidden')
      await picker.getByRole('slider').press('End')
      await picker.locator('.ds-effort-glint').waitFor({ state: 'detached' })
      assert.equal(await picker.getAttribute('data-effort-look'), 'ultra')
      assert.match(await fill.evaluate(el => getComputedStyle(el, '::before').backgroundImage), /radial-gradient/)
      await page.keyboard.press('Escape')
    }
    if (reasoningOnly) break
    // Cold Windows Vite transforms need the same budget as renderer readiness.
    await page.goto(url, { timeout: 90_000 })
    await page.locator('.ds-composer-voice-action').waitFor({ state: 'attached', timeout: 90_000 })
    await page.locator('.ds-composer-prompt-optimize-action').waitFor({ state: 'attached' })
    for (const language of ['en', 'zh']) {
      await page.evaluate(language => window.composerFixture.language(language), language)
      for (const height of [900, 720]) {
        for (const width of [360, 420, 640, 720, 760, 800, 820, 1000]) {
          await resize(width, height)
          const actual = await geometry(page)
          assert.ok(actual.buttons.every(button => button.label), 'all controls need accessible names')
          if (language === 'zh') assert.match(actual.buttons[0].label, /[\u3400-\u9fff]/)
          measurements.push({ phase, language, width, height, ...actual })
          if (evidence) await page.screenshot({ path: join(evidence, `${phase}-${language}-${width}x${height}.png`) })
          if (phase === 'baseline') assertBaseline(actual)
          else assertGeometry(actual)
          console.log(`${phase}: ${language} ${width}x${height} DPR=${actual.dpr} composer content=${actual.contentWidth} PASS`)
        }
      }
    }
    if (phase === 'fixed') {
      // The fixture adds ~150px of stage padding; `agent` widths are shifted to match the Work rail's content widths.
      await exerciseVariant(url, 'work', [240, 280, 320, 360, 400, 440, 520, 640])
      await exerciseVariant(url, 'agent', [388, 428, 468, 508, 548, 628, 708, 788])
    }
    if (phase === 'fixed') {
      await page.goto(url, { timeout: 90_000 })
      await page.locator('.ds-composer-voice-action').waitFor({ state: 'attached', timeout: 90_000 })
      await assertInteractions()
      await exercisePrediction(url)
      await exerciseRoomPrediction(url)
    }
    await server.close()
    server = undefined
  }
  assert.deepEqual(errors, [], 'the real composer must render without page errors')
  console.log(actionsOnly ? `Assistant actions: ${measurements.length} layouts PASS`
    : translationOnly ? 'Desktop translation PASS' : predictionOnly ? 'Desktop textarea and Rooms rich composer predictions PASS'
    : reasoningOnly ? 'Kun and Codex reasoning picker layout and selection PASS' : expectHidden
    ? `Baseline: ${measurements.length} real-renderer layouts reproduce the CSS visibility policy PASS`
    : `Composer scaled controls: ${measurements.length} real-renderer layouts and settings/optimize/send/recording PASS`)
} catch (error) {
  if (evidence && page && !page.isClosed()) {
    await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined)
    await writeFile(join(evidence, 'failure.html'), await page.content()).catch(() => undefined)
    await writeFile(join(evidence, 'page-errors.json'), JSON.stringify(errors, null, 2))
  }
  throw error
} finally {
  if (evidence) await writeFile(join(evidence, 'geometry.json'), JSON.stringify(measurements, null, 2))
  await electron?.close()
  await browser?.close()
  await server?.close()
  await rm(temporary, { recursive: true, force: true })
}

async function exercisePrediction(url) {
  await resize(360, 720)
  await page.goto(`${url}?variant=prediction&language=zh`, { waitUntil: 'commit' })
  await page.bringToFront()
  const field = page.locator('.ds-composer-textarea')
  const preview = page.locator('[data-composer-prediction]')
  const calls = () => page.evaluate(() => window.composerFixture.calls)
  const complete = async (turn) => {
    await field.focus()
    await page.evaluate((id) => window.composerPredictionFixture.finish(id), turn)
    await preview.waitFor({ state: 'visible' })
  }

  await field.waitFor({ state: 'visible', timeout: 180_000 })
  await page.waitForFunction(() => document.hasFocus())
  await complete('tab')
  const text = await preview.locator('[role="status"]').textContent()
  assert.ok(text?.startsWith('接下来请把 Windows'))
  assert.equal(await field.inputValue(), '')
  assert.ok(await page.locator('.ds-composer-primary-action').isDisabled())
  const wrapped = await preview.locator('[role="status"]').evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getClientRects().length > 1 && element.scrollWidth <= element.clientWidth + 1
  })
  assert.ok(wrapped, 'Chinese preview must wrap within the narrow composer')
  await field.press('Tab')
  await preview.waitFor({ state: 'detached' })
  assert.equal(await field.inputValue(), text)
  assert.deepEqual((await calls()).sent, [])
  await field.fill('先验证手机的线路切换。')
  await field.press('Enter')
  await page.waitForFunction(() => window.composerFixture.calls.sent.length > 0)
  assert.deepEqual((await calls()).sent, ['先验证手机的线路切换。'])
  const clearDraft = () => page.evaluate(() => window.composerPredictionFixture.clear())
  await clearDraft()
  await complete('escape')
  await field.press('Escape')
  await preview.waitFor({ state: 'detached' })
  assert.equal(await field.inputValue(), '')

  await complete('ime')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: 'shouji', selectionStart: 6, selectionEnd: 6 })
  await preview.waitFor({ state: 'detached' })
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })
  await cdp.send('Input.insertText', { text: '手机' })
  assert.equal(await field.inputValue(), '手机')
  assert.deepEqual((await calls()).sent, ['先验证手机的线路切换。'])
  await cdp.detach()

  await clearDraft()
  await complete('click')
  await preview.getByRole('button', { name: '采纳建议' }).click()
  assert.equal(await field.inputValue(), text)
  assert.equal((await calls()).predictions, 4)
  assert.deepEqual((await calls()).sent, ['先验证手机的线路切换。'])
  if (electron) {
    await clearDraft()
    await page.waitForFunction(() => document.querySelector('.ds-composer-textarea').value === '')
    // Playwright normally forces document.hasFocus() to stay true in background pages.
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: false })
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
    await page.waitForFunction(() => !document.hasFocus(), null, { polling: 50, timeout: 5_000 })
    await page.evaluate(() => window.composerPredictionFixture.finish('background'))
    await page.waitForFunction(() => window.composerPredictionFixture.turn === 'background', null, { polling: 50 })
    assert.equal((await calls()).predictions, 4)
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
    await page.bringToFront()
    // Restore Playwright's foreground behavior even on runners without a window manager.
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await page.waitForFunction(() => document.hasFocus() && !document.hidden, null, { timeout: 5_000 })
    await preview.waitFor({ state: 'visible', timeout: 5_000 })
    await session.detach()
    assert.equal((await calls()).predictions, 5)
    assert.equal(await field.inputValue(), '')
    console.log('Electron: deferred prediction until the window regained focus PASS')
  }
  console.log('Desktop textarea: IME, Tab, click, and explicit send PASS')
}

async function exerciseRoomPrediction(url) {
  await resize(480, 720)
  await page.goto(`${url}?variant=room-prediction&language=zh`, { waitUntil: 'commit' })
  await page.bringToFront()
  const field = page.locator('.rooms-rich-input[contenteditable="true"]')
  const preview = page.locator('[data-composer-prediction]')
  const calls = () => page.evaluate(() => window.roomVoiceFixture.calls)
  const complete = async (turn) => {
    await field.focus()
    await page.evaluate((id) => window.roomPredictionFixture.finish(id), turn)
    await preview.waitFor({ state: 'visible' })
  }

  await field.waitFor({ state: 'visible', timeout: 180_000 })
  await page.waitForFunction(() => document.hasFocus())
  await complete('room-ime')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: 'yanshou', selectionStart: 7, selectionEnd: 7 })
  await preview.waitFor({ state: 'detached' })
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })
  await cdp.send('Input.insertText', { text: '验收' })
  await page.waitForFunction(() => document.querySelector('.rooms-rich-input[contenteditable]').textContent === '验收')
  await cdp.detach()
  assert.deepEqual((await calls()).sent, [])
  await field.fill('')
  await complete('room-tab')
  assert.equal(await field.textContent(), '')
  await field.press('Tab')
  await preview.waitFor({ state: 'detached' })
  assert.equal(await field.textContent(), '把验收结果发给我。')
  assert.deepEqual((await calls()).sent, [])
  await field.press('Enter')
  await page.waitForFunction(() => window.roomVoiceFixture.calls.sent.length > 0)
  assert.deepEqual((await calls()).sent.map((message) => message.body), ['把验收结果发给我。'])
  assert.equal((await calls()).predictions, 2)
  console.log('Rooms rich composer: IME, Tab, and explicit send PASS')
}

async function fixtureServer(phase) {
  return createServer({ configFile: false, root: repository,
    esbuild: { jsx: 'automatic' },
    optimizeDeps: {
      entries: [`src/renderer/src/components/chat/${chatFixture}.tsx`],
      include: ['@tiptap/core', '@tiptap/react', '@tiptap/starter-kit']
    },
    cacheDir: join(temporary, `vite-${phase}`),
    resolve: { alias: { '@renderer': resolve(repository, 'src/renderer/src'), '@shared': resolve(repository, 'src/shared') } },
    server: { host: '127.0.0.1', port: 0, ...(process.argv.includes('--serve') ? {} : { watch: null }) },
    plugins: [{ name: 'scaled-composer-fixture', enforce: 'pre',
      async transform(code, id) {
        if (phase !== 'baseline' || !id.endsWith('/styles/base-shell.css')) return
        // PostCSS inlines nested imports without invoking Vite transforms for
        // each leaf. Expand this import-only entry in the original order so the
        // baseline replaces the actual leaf, without moving later imports after
        // CSS rules (invalid @import ordering) or changing the cascade.
        const imports = [...code.matchAll(/@import ['"](.+?)['"];?/g)]
        assert.ok(imports.some(match => match[1] === './base-shell/session-sidebar-shell.css'),
          'base-shell.css must import the composer stylesheet')
        for (const match of imports) {
          const source = match[1] === './base-shell/session-sidebar-shell.css'
            ? baselineCss : resolve(dirname(id), match[1])
          code = code.replace(match[0], await readFile(source, 'utf8'))
        }
        return code
      },
      configureServer(vite) {
        vite.middlewares.use(async (request, response, next) => {
          if (!request.url?.startsWith('/__composer')) return next()
          const room = new URL(request.url, 'http://localhost').searchParams.get('variant') === 'room-prediction'
          const fixture = room ? 'rooms/RoomVoiceInputSmokeFixture' : `chat/${chatFixture}`
          response.setHeader('Content-Type', 'text/html')
          response.end(await vite.transformIndexHtml('/__composer', `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/src/renderer/src/components/${fixture}.tsx"></script></body></html>`))
        })
      }
    }]
  })
}

async function resize(width, height) {
  if (electron) {
    await electron.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height)
    }, { width, height })
  } else await page.setViewportSize({ width, height })
  await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, { width, height })
}

async function geometry(page) {
  return page.evaluate(() => {
    const box = element => {
      const { x, y, width, height, right, bottom } = element.getBoundingClientRect()
      return { x, y, width, height, right, bottom }
    }
    const root = document.querySelector('.ds-floating-composer')
    const rootStyle = getComputedStyle(root)
    const buttonInfo = element => {
      const bounds = box(element)
      const style = getComputedStyle(element)
      const visible = style.display !== 'none' && style.visibility !== 'hidden' && bounds.width > 0
      const center = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      return { ...bounds, display: style.display, visible, hittable: visible && element.contains(center),
        label: element.getAttribute('aria-label') }
    }
    const buttons = ['voice', 'prompt-optimize', 'primary'].map(name => {
      const element = document.querySelector(`.ds-composer-${name}-action`)
      return { name, present: !!element, ...(element ? buttonInfo(element) : {}) }
    })
    return { dpr: devicePixelRatio, viewport: { width: innerWidth, height: innerHeight },
      root: box(root), contentWidth: root.clientWidth - parseFloat(rootStyle.paddingLeft) - parseFloat(rootStyle.paddingRight),
      toolbar: box(document.querySelector('.ds-composer-toolbar')), buttons,
      model: box(document.querySelector('.ds-composer-model-picker')),
      overflow: document.documentElement.scrollWidth > innerWidth }
  })
}
function assertBaseline(actual) {
  assert.equal(actual.dpr, 1.5)
  for (const button of actual.buttons.slice(0, 2)) {
    assert.equal(button.present, true, `${button.name} must exist in baseline DOM`)
    assert.equal(button.display === 'none', actual.contentWidth <= 760, JSON.stringify(actual))
  }
}
function assertGeometry(actual) {
  assert.equal(actual.dpr, 1.5)
  assert.equal(actual.overflow, false)
  assert.ok(actual.root.x >= 0 && actual.root.right <= actual.viewport.width + 1, JSON.stringify(actual))
  const visible = [...actual.buttons, { name: 'model', ...actual.model }]
  for (const button of actual.buttons) {
    assert.equal(button.present, true)
    assert.equal(button.visible, true, `${button.name} must be visible`)
    assert.equal(button.hittable, true, `${button.name} must not be clipped or covered`)
    assert.ok(button.width >= 32 && button.height >= 32, JSON.stringify(button))
  }
  for (const control of visible) {
    assert.ok(control.width > 0, JSON.stringify(control))
    assert.ok(control.x >= actual.toolbar.x - 1 && control.right <= actual.toolbar.right + 1, JSON.stringify(actual))
    assert.ok(control.y >= actual.toolbar.y - 1 && control.bottom <= actual.toolbar.bottom + 1, JSON.stringify(actual))
  }
  for (let i = 0; i < visible.length; i++) for (let j = i + 1; j < visible.length; j++) {
    const a = visible[i], b = visible[j]
    const overlap = Math.min(a.right, b.right) - Math.max(a.x, b.x) > 1
      && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 1
    assert.equal(overlap, false, `${a.name} overlaps ${b.name}: ${JSON.stringify(actual)}`)
  }
}

async function assertInteractions() {
  await resize(360, 720)
  await page.evaluate(() => window.composerFixture.language('zh'))
  await page.evaluate(() => window.composerFixture.setEnabled(false))
  await page.locator('.ds-composer-voice-action').waitFor({ state: 'detached' })
  await page.locator('.ds-composer-prompt-optimize-action').waitFor({ state: 'detached' })
  await page.evaluate(() => window.composerFixture.setEnabled(true))
  await page.locator('.ds-composer-voice-action').waitFor({ state: 'visible' })
  await page.locator('.ds-composer-prompt-optimize-action').waitFor({ state: 'visible' })
  assertGeometry(await geometry(page))
  await page.locator('.ds-composer-textarea').fill('Explain the change')
  await page.locator('.ds-composer-prompt-optimize-action').click()
  await page.waitForFunction(() => document.querySelector('.ds-composer-textarea').value === 'Optimized: Explain the change')
  // The rewrite offers an undo; Undo restores the draft and the second run replaces it again.
  await page.locator('[data-prompt-enhance-status="done"] button').first().click()
  await page.waitForFunction(() => document.querySelector('.ds-composer-textarea').value === 'Explain the change')
  await page.locator('.ds-composer-prompt-optimize-action').click()
  await page.waitForFunction(() => document.querySelector('.ds-composer-textarea').value === 'Optimized: Explain the change')
  await page.locator('.ds-composer-primary-action').click()
  assert.deepEqual(await page.evaluate(() => window.composerFixture.calls.sent), ['Optimized: Explain the change'])
  assert.deepEqual(await page.evaluate(() => window.composerFixture.calls.optimized), ['Explain the change', 'Explain the change'])
  await page.locator('.ds-composer-voice-action').click()
  const recording = page.locator('.ds-composer-toolbar-actions')
  await recording.locator('canvas').waitFor({ state: 'visible' })
  const recordingGeometry = await recording.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    return [...element.querySelectorAll('button')].map(button => {
      const box = button.getBoundingClientRect()
      // DPR 1.5 can differ by a few floating-point ulps at a shared edge.
      // Match the one-CSS-pixel tolerance of the normal control assertions.
      return { x: box.x, y: box.y, right: box.right, bottom: box.bottom,
        container: { x: bounds.x, y: bounds.y, right: bounds.right, bottom: bounds.bottom },
        width: box.width, height: box.height,
        within: box.left >= bounds.left - 1 && box.right <= bounds.right + 1
          && box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1,
        hittable: button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) }
    })
  })
  if (evidence) {
    await writeFile(join(evidence, 'recording-geometry.json'), JSON.stringify(recordingGeometry, null, 2))
    await page.screenshot({ path: join(evidence, 'fixed-zh-360x720-recording.png') })
  }
  assert.equal(recordingGeometry.length, 2)
  for (const button of recordingGeometry) {
    assert.ok(button.width >= 32 && button.height >= 32 && button.within && button.hittable, JSON.stringify(recordingGeometry))
  }
  assert.ok(recordingGeometry[0].right <= recordingGeometry[1].x + 1, 'recording buttons must not overlap')
  // The production recorder intentionally rejects recordings shorter than 500ms.
  await page.waitForTimeout(650)
  await recording.locator('button').first().click()
  await page.waitForFunction(() => window.composerFixture.calls.transcribed === 1)
  await page.locator('.ds-composer-voice-action').waitFor({ state: 'visible' })
  assert.match(await page.locator('.ds-composer-textarea').inputValue(), /Recorded fixture text$/)
  assertGeometry(await geometry(page))
}

// The Work assistant composer in a narrow rail, and Code with a third-party
// Agent: always one row, the controls never overlap or clip, and words give way
// (Agent name, model name, level) instead of the actions wrapping.
async function exerciseVariant(url, variant, widths) {
  await page.goto(`${url}?variant=${variant}`, { timeout: 90_000 })
  await page.locator('[data-agent-mode-trigger]').waitFor({ timeout: 90_000 })
  for (const effort of ['auto', 'high']) {
    await page.evaluate(effort => window.composerFixtureEffort(effort), effort)
    for (const enabled of [false, true]) {
      await page.evaluate(enabled => window.composerFixture.setEnabled(enabled), enabled)
      if (enabled) await page.locator('.ds-composer-voice-action').waitFor({ state: 'visible' })
      else await page.locator('.ds-composer-voice-action').waitFor({ state: 'detached' })
      for (const language of ['en', 'zh']) {
        await page.evaluate(language => window.composerFixture.language(language), language)
        for (const width of widths) {
          await resize(width, 900)
          await page.waitForTimeout(60)
          const actual = await workGeometry(page)
          measurements.push({ phase: variant, effort, enabled, language, width, ...actual })
          if (evidence && language === 'zh') await page.screenshot({ path: join(evidence, `${variant}-${effort}-${enabled ? 'actions' : 'plain'}-${width}.png`),
            clip: { x: 0, y: Math.max(0, actual.root.y - 8), width, height: actual.root.height + 16 } })
          assertWorkGeometry(actual, { enabled })
          console.log(`${variant}: ${effort} ${enabled ? 'voice+optimize' : 'plain'} ${language} ${width}px rows=${actual.rows} model=${actual.modelText.visible}/${actual.modelText.full} PASS`)
        }
      }
    }
  }
}

async function exerciseReasoningSegments(url, language, labels, agent = 'codex') {
  const ultraId = agent === 'kun' ? 'kun-ultra' : 'ultra'
  await resize(360, 720)
  await page.goto(`${url}?variant=reasoning&language=${language}&agent=${agent}`, { timeout: 90_000 })
  await page.locator('[data-composer-model-trigger]').click({ timeout: 90_000 })
  const section = page.locator('[data-composer-model-panel] [data-composer-reasoning-section]')
  const radios = section.locator('.ds-composer-reasoning-segments').getByRole('radio')
  await radios.first().waitFor({ state: 'visible' })
  const boxes = await radios.evaluateAll(buttons => buttons.map(button => {
    const { x, y, width } = button.getBoundingClientRect()
    return { label: button.textContent, x, y, width, fits: button.scrollWidth <= button.clientWidth }
  }))
  assert.deepEqual(await radios.allTextContents(), labels)
  const gap = boxes[1].x - boxes[0].x - boxes[0].width
  for (const [index, box] of boxes.entries()) {
    assert.ok(box.fits && Math.abs(box.width - boxes[0].width) < 1 && Math.abs(box.y - boxes[0].y) < 1,
      `${language} model menu should fit one row of equal-width buttons: ${JSON.stringify(boxes)}`)
    if (index > 0) assert.ok(Math.abs(box.x - boxes[index - 1].x - boxes[index - 1].width - gap) < 1,
      'all reasoning buttons have the same spacing')
  }
  assert.equal(await radios.last().getAttribute('aria-checked'), 'true')
  if (evidence) await section.screenshot({ path: join(evidence, `reasoning-${language}-model.png`), animations: 'disabled' })
  await radios.first().click()
  assert.equal(await radios.first().getAttribute('aria-checked'), 'true')
  if (evidence) await section.screenshot({ path: join(evidence, `reasoning-${language}-default.png`), animations: 'disabled' })
  await radios.first().press('ArrowRight')
  assert.equal(await radios.nth(1).getAttribute('aria-checked'), 'true')
  await page.keyboard.press('Escape')

  const trigger = page.locator('[data-composer-effort-trigger]')
  await trigger.click()
  const popover = page.locator('[data-composer-effort-popover]')
  const slider = popover.getByRole('slider')
  await slider.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.activeElement?.matches('.ds-composer-effort-range'))
  await slider.press('Home')
  assert.equal(await trigger.getAttribute('data-effort-level'), 'auto')
  assert.equal(await popover.locator('[data-effort-stop="auto"]').getAttribute('data-reached'), null)
  await slider.press('End')
  assert.equal(await trigger.getAttribute('data-effort-level'), ultraId)
  assert.equal(await popover.locator('[data-effort-value]').textContent(), 'Ultra')
  assert.notEqual(await popover.locator('.ds-composer-effort-fill').getAttribute('data-at-end'), null)
  const panelBox = await popover.boundingBox()
  assert.ok(panelBox && panelBox.x >= 0 && panelBox.x + panelBox.width <= 360 && panelBox.y >= 0,
    `${language} quick slider must stay inside the viewport: ${JSON.stringify(panelBox)}`)
  if (evidence) await popover.screenshot({ path: join(evidence, `reasoning-${language}-slider.png`), animations: 'disabled' })

  const ultra = await popover.locator(`[data-effort-stop="${ultraId}"]`).boundingBox()
  const high = await popover.locator('[data-effort-stop="high"]').boundingBox()
  assert.ok(ultra && high)
  await page.mouse.move(ultra.x + ultra.width / 2, ultra.y + ultra.height / 2)
  await page.mouse.down()
  await page.mouse.move(high.x + high.width / 2, high.y + high.height / 2, { steps: 5 })
  await page.mouse.up()
  assert.equal(await trigger.getAttribute('data-effort-level'), 'high')
  await popover.locator('[data-effort-reset]').click()
  assert.equal(await trigger.getAttribute('data-effort-level'), 'auto')
  await page.keyboard.press('Escape')
  await popover.waitFor({ state: 'hidden' })
  assert.equal(await trigger.evaluate(button => document.activeElement === button), true)
}

async function workGeometry(page) {
  return page.evaluate(() => {
    const box = element => {
      const { x, y, width, height, right, bottom } = element.getBoundingClientRect()
      return { x, y, width, height, right, bottom }
    }
    const control = (name, selector) => {
      const element = document.querySelector(selector)
      if (!element) return { name, present: false }
      const bounds = box(element)
      const style = getComputedStyle(element)
      const visible = style.display !== 'none' && style.visibility !== 'hidden' && bounds.width > 0
      const center = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      return { name, present: true, ...bounds, visible, hittable: visible && element.contains(center) }
    }
    const controls = [
      control('menu', '.ds-composer-menu-button'),
      control('agent', '[data-agent-mode-trigger]'),
      control('permission', '.ds-composer-permission-button'),
      control('model', '.ds-composer-model-trigger'),
      control('voice', '.ds-composer-voice-action'),
      control('optimize', '.ds-composer-prompt-optimize-action'),
      control('send', '.ds-composer-primary-action')
    ].filter(item => item.present && item.visible)
    const modelName = document.querySelector('.ds-composer-model-trigger-model')
    const rows = new Set(controls.map(item => Math.round((item.y + item.height / 2) / 12))).size
    return { root: box(document.querySelector('.ds-floating-composer')), toolbar: box(document.querySelector('.ds-composer-toolbar')),
      controls, rows, overflow: document.documentElement.scrollWidth > innerWidth,
      agentLabel: document.querySelector('[data-agent-mode-trigger]')?.innerText.trim() ?? '',
      modelText: { visible: modelName?.clientWidth ?? 0, full: modelName?.scrollWidth ?? 0 } }
  })
}

function assertWorkGeometry(actual, { enabled }) {
  const detail = JSON.stringify(actual)
  assert.equal(actual.overflow, false, detail)
  for (const name of ['menu', 'agent', 'permission', 'model', 'send', ...(enabled ? ['voice', 'optimize'] : [])]) {
    const item = actual.controls.find(control => control.name === name)
    assert.ok(item, `${name} is shown: ${detail}`)
    assert.equal(item.hittable, true, `${name} must not be clipped or covered: ${detail}`)
    assert.ok(item.x >= actual.toolbar.x - 1 && item.right <= actual.toolbar.right + 1, `${name} inside the toolbar: ${detail}`)
  }
  for (let i = 0; i < actual.controls.length; i++) for (let j = i + 1; j < actual.controls.length; j++) {
    const a = actual.controls[i], b = actual.controls[j]
    const overlap = Math.min(a.right, b.right) - Math.max(a.x, b.x) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 1
    assert.equal(overlap, false, `${a.name} overlaps ${b.name}: ${detail}`)
  }
  // The model name is whole, readable (~9 characters) or hidden; never a sliver.
  const { visible, full } = actual.modelText
  assert.ok(visible === 0 || visible >= Math.min(full, 60), `model name squeezed: ${detail}`)
  // Never a second row: the toolbar gives up words, not its layout. Only a
  // toolbar under ~220px with voice and optimize both on (the last-resort
  // level 7) may wrap, because clipping an action would be worse.
  const wrapAllowed = enabled && actual.toolbar.width < 220
  assert.ok(actual.rows === 1 || (wrapAllowed && actual.rows === 2), `one toolbar row: ${detail}`)
}
