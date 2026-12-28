import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import { createServer } from 'vite'

// The private-chat page in real Electron: task receipts, the handoff tray and
// the header, with synthetic host data. No user profile, runtime, model account, or network service is used.
const require = createRequire(import.meta.url)
const repository = fileURLToPath(new URL('../', import.meta.url))
const temporary = await mkdtemp(join(repository, 'node_modules/.kun-room-handoffs-'))
const evidence = resolve(process.env.KUN_ROOM_HANDOFFS_EVIDENCE || 'dist/room-handoffs')
const metrics = [], errors = []
let server, application, page, fatal
const html = `<!doctype html><html lang="zh"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,">
<style>html,body,#root{height:100%;margin:0;overflow:hidden}
</style></head><body><div id="root"></div>
<script type="module" src="/scripts/fixtures/room-handoffs.tsx"></script></body></html>`

try {
  await mkdir(evidence, { recursive: true })
  server = await createServer({
    configFile: false, root: repository, cacheDir: join(temporary, 'vite-cache'),
    esbuild: { jsx: 'automatic' }, // Crawl the page up front: a dependency found later reloads it mid-check.
    optimizeDeps: { entries: ['scripts/fixtures/room-handoffs.tsx'] }, css: { postcss: repository },
    resolve: { alias: {
      '@renderer': resolve(repository, 'src/renderer/src'), '@shared': resolve(repository, 'src/shared'),
      '@kun/provider-catalog': resolve(repository, 'packages/provider-catalog/src/index.ts'),
      '@kun/extension-api': resolve(repository, 'packages/extension-api/src/index.ts'),
      '@kun/extension-react': resolve(repository, 'packages/extension-react/src/index.ts')
    } },
    server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/*'] } },
    plugins: [{ name: 'room-handoffs-fixture', configureServer(vite) {
      vite.middlewares.use(async (request, response, next) => {
        if (request.url?.split('?')[0] !== '/__room_handoffs') return next()
        response.setHeader('Content-Type', 'text/html')
        response.end(await vite.transformIndexHtml('/__room_handoffs', html))
      })
    } }]
  })
  await server.listen()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  const main = join(temporary, 'main.cjs')
  await writeFile(main, `const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(join(temporary, 'profile'))});
app.whenReady().then(()=>{const win=new BrowserWindow({width:1360,height:860,show:true,
webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});win.loadURL('about:blank')});
app.on('window-all-closed',()=>app.quit());`)
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  application = await _electron.launch({ executablePath: require('electron'), args: [main], env, timeout: 60_000 })
  page = await application.firstWindow({ timeout: 60_000 })
  page.on('pageerror', error => errors.push(error.stack || error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.context().route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort('blockedbyclient'))
  page.setDefaultTimeout(15_000)
  await page.goto(origin + '/__room_handoffs', { timeout: 240_000 })
  await page.waitForFunction(() => window.roomHandoffFixture?.ready, null, { timeout: 120_000 })
  const fixture = (name, value) => page.evaluate(([key, input]) => window.roomHandoffFixture[key](input), [name, value])
  const settle = () => page.waitForTimeout(400)
  const shot = (name) => page.screenshot({ path: join(evidence, name + '.png') })
  const card = (title) => page.locator('.rooms-workbench-card', { hasText: title })
  await page.locator('.rooms-handoff-summary').waitFor()
  await page.locator('[data-streamdown="strong"]').first().waitFor()
  await settle()

  // Literal Markdown marks never reach the reader, in replies or in cards.
  const timeline = page.locator('.rooms-timeline-column')
  assert.doesNotMatch(await timeline.innerText(), /\*\*|###/)
  assert.equal(await page.locator('[data-streamdown="strong"]', { hasText: '验证结果：' }).count(), 1)
  const lead = page.locator('[data-lead] [data-streamdown="strong"]').first()
  assert.equal(await lead.evaluate((element) => getComputedStyle(element).display), 'block')

  // An answered task is one line; an unanswered one keeps its conclusion.
  const fix = card('修复 Token Plan'), silent = card('整理发布说明')
  assert.ok((await fix.boundingBox()).height < 64)
  assert.equal(await fix.locator('.rooms-workbench-conclusion').count(), 0)
  assert.match(await silent.locator('.rooms-workbench-conclusion').innerText(), /已完成本地修复/)

  // A pending decision changes the summary and leaves the tray folded.
  const summary = page.locator('.rooms-handoff-summary'), list = page.locator('.rooms-handoff-surface ul')
  assert.equal(await summary.getAttribute('aria-expanded'), 'false')
  assert.ok(!(await list.isVisible()))
  assert.match(await summary.innerText(), /1 项待确认[\s\S]*1 项进行中/)
  assert.match(await page.locator('.sidebar-menu-row').innerText(), /1 项待确认/)
  const tray = await page.locator('.rooms-handoff-surface').boundingBox(), composer = await page.locator('.rooms-composer-surface').boundingBox()
  assert.ok(tray.y + tray.height > composer.y && tray.y + 38 <= composer.y + 1, JSON.stringify({ tray, composer }))
  await shot('busy-light')

  await fix.scrollIntoViewIfNeeded()
  await timeline.locator('..').evaluate((element) => { element.scrollTop = 0 })
  await settle(); await shot('done-light')
  await fix.getByRole('button', { name: '展开任务详情' }).click()
  assert.equal(await fix.locator('.rooms-workbench-record li button').count(), 5)
  assert.match(await fix.locator('.rooms-workbench-record code').first().innerText(), /^node_modules/)
  await fix.locator('.rooms-workbench-record').last().scrollIntoViewIfNeeded()
  await settle(); await shot('details-light')
  await fix.getByRole('button', { name: '在 Code 中打开' }).click()
  assert.deepEqual(await page.evaluate(() => window.roomHandoffFixture.opened), ['thread-fix'])

  // The rail owns its tools; folding it moves them into the header.
  assert.equal(await page.locator('.direct-header [data-header-tool]').count(), 0)
  await fixture('rail', true); await settle()
  assert.equal(await page.locator('.direct-header [data-header-tool]').count(), 2)
  await fixture('rail', false)

  await fixture('focus', false); await fixture('connect', ['weixin']); await fixture('theme', 'dark')
  await summary.click()
  await list.getByRole('button').first().click()
  await settle(); await shot('busy-dark-open')
  const overlap = await page.evaluate(() => {
    const scroller = document.querySelector('.rooms-timeline-scroll').getBoundingClientRect()
    return scroller.bottom - document.querySelector('.rooms-handoff-surface').getBoundingClientRect().top
  })
  assert.ok(overlap <= 1, `The tray must not cover the conversation: ${overlap}`)

  // Confirming turns the only full card into a line and clears the request for attention.
  await card('修复历史记录').getByRole('button', { name: '开始' }).click()
  await page.waitForFunction(() => !document.querySelector('[data-tone="needs"]'))
  assert.ok((await page.evaluate(() => window.roomHandoffFixture.calls)).some((call) => call.endsWith('/link-history/confirm')))
  await settle(); await shot('confirmed-dark')

  await fixture('theme', 'light')
  for (const width of [900, 700]) {
    await application.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].setContentSize(value, 820), width)
    await settle(); await shot('width-' + width)
    assert.ok(await summary.isVisible(), `The page must stay mounted at ${width}px`)
    const title = await page.locator('.rooms-workbench-receipt h4').last().evaluate((element) => element.scrollWidth <= element.clientWidth)
    assert.ok(title, `Task titles stay readable at ${width}px`)
    const spill = await page.evaluate(() => [...document.querySelectorAll('.direct-header, .rooms-workbench-receipt, .rooms-handoff-summary')]
      .filter((element) => element.scrollWidth > element.clientWidth + 1).map((element) => element.className))
    assert.deepEqual(spill, [], `Overflow at ${width}px`)
  }
  metrics.push({ tray, composer, overlap })
} catch (error) {
  fatal = error
  await page?.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined)
} finally {
  console.log(JSON.stringify({ ok: !fatal, metrics, errors: errors.slice(0, 20) }, null, 2))
  await application?.close().catch(() => undefined)
  await server?.close()
  await rm(temporary, { recursive: true, force: true })
}
if (fatal) throw fatal
