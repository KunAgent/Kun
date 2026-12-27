// Runs the built notes page, sandboxed preloads and remote writer in an isolated profile.
'use strict'
const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { promisify } = require('node:util')
const { build } = require('esbuild')
const { _electron } = require('playwright-core')
const { scrubDesktopEnvironment } = require('./smoke-packaged-extension-desktop-runtime.cjs')

async function checkCompactListLayout(page, narrow) {
  await page.waitForFunction(small => (innerWidth <= 350) === small, narrow)
  const source = page.getByRole('button', { name: '查看日记原文', exact: true })
  assert.equal(await source.count(), 1)
  assert.equal(await source.innerText(), narrow ? '原文' : '日记原文')
  assert.equal(await page.getByRole('button', { name: '展开桌面待办', exact: true }).innerText(), narrow ? '展开' : '展开桌面待办')
  assert.deepEqual(await page.locator('.ct-modes button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))),
    ['清单', '四象限', '日历'])
  const issues = await page.evaluate(() => {
    const issues = []
    for (const selectors of [
      ['.ct-date-slot', '.ct-day-nav'], ['.ct-modes', '.ct-expand'],
      ['.note-list-head h1', '.note-open-original', '.note-list-head .note-task-add']
    ]) {
      let previous
      for (const selector of selectors) {
        const box = document.querySelector(selector).getBoundingClientRect()
        if (!box.width || box.left < 0 || box.right > innerWidth + 1 ||
            (previous && (box.left < previous.right - 1 || box.top >= previous.bottom))) issues.push(selector)
        previous = box
      }
    }
    for (const label of document.querySelectorAll('.ct-mode-label, .ct-sync-label')) {
      if (label.scrollWidth > label.clientWidth + 1) issues.push(label.textContent)
    }
    return issues
  })
  assert.deepEqual(issues, [], 'Compact controls must fit on their rows without clipped labels')
}

async function checkCompactComposer(page) {
  const list = page.locator('.is-compact-list')
  const add = list.getByRole('button', { name: '添加待办', exact: true })
  await add.click()
  const input = list.getByRole('textbox', { name: '添加待办', exact: true })
  assert.ok(await input.evaluate(el => el === document.activeElement))
  assert.equal(await list.locator('.note-compact-empty').count(), 0)
  await input.fill('  ')
  await input.press('Enter')
  await input.fill('整理发布清单')
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  assert.equal(await input.inputValue(), '整理发布清单')
  for (const title of ['整理发布清单', '核对发布说明']) {
    await input.fill(title)
    await input.press('Enter')
    await list.locator('.note-current-rows').getByRole('checkbox', { name: title }).waitFor()
    assert.equal(await input.inputValue(), '')
    assert.ok(await input.evaluate(el => el === document.activeElement))
  }
  await input.fill('不要保存这行')
  await input.press('Escape')
  await page.waitForFunction(() => document.activeElement?.matches('.note-list-head .note-task-add'))
  await list.getByRole('checkbox', { name: '整理发布清单' }).check()
  await list.getByText('已完成 1/2 项待办', { exact: true }).waitFor()
}

const listPaper = page => page.locator('.is-compact-list').evaluate(el => getComputedStyle(el).backgroundColor)

async function checkAgentRollover(page, runtimeDir, notes, day) {
  const sourceDay = '2000-01-01'
  await writeFile(join(notes, sourceDay + '.md'), '- 手机端\n  - [ ] 整理待办 [会话](kun://thread/demo)\n  - [x] 已完成')
  const fixtureUrl = pathToFileURL(join(runtimeDir, 'workbench-bridge', 'workbench-test-support.js')).href
  await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
    const [url, dailyNotesRoot, fromDay, toDay] = process.argv.slice(1)
    delete process.env.KUN_TODO_BINDING
    delete process.env.KUN_DAILY_NOTES_DIR
    const { workbenchFixture } = await import(url)
    const f = await workbenchFixture()
    try {
      await f.bridge.directory.set({ dailyNotesRoot, workRoots: [], codeProjects: [] })
      const result = await f.run('rollover_daily_note_tasks', { fromDays: [fromDay], toDay })
      if (result.output.movedCount !== 1) throw new Error(JSON.stringify(result.output))
    } finally { await f.cleanup() }
  `, fixtureUrl, notes, sourceDay, day], { timeout: 15_000 })
  await page.getByRole('checkbox', { name: '整理待办', exact: true }).waitFor()
  assert.equal(await readFile(join(notes, sourceDay + '.md'), 'utf8'), '- 手机端\n  - [x] 已完成')
  assert.match(await readFile(join(notes, day + '.md'), 'utf8'), /\[会话\]\(kun:\/\/thread\/demo\)/)
}

async function checkDesktopOutline(page, { day, parent, child, grandchild }) {
  const list = page.locator('.dnt-main')
  const row = title => list.locator('.dnt-task-button').filter({ hasText: title })
  const nestedTask = row(grandchild)
  const expand = title => list.getByRole('button', { name: `展开「${title}」的子任务`, exact: true })
  const dateHeading = list.locator('.dnt-section-toggle').filter({ has: page.locator(`time[datetime="${day}"]`) })
  await row(parent).waitFor()
  await row(child).waitFor({ state: 'hidden' })
  await expand(parent).press('Enter')
  await expand(child).click()
  await nestedTask.waitFor()

  await dateHeading.press('Space')
  assert.equal(await dateHeading.getAttribute('aria-expanded'), 'false')
  await nestedTask.waitFor({ state: 'hidden' })
  assert.equal(await list.getByRole('button', { name: grandchild, exact: true }).count(), 0)
  await dateHeading.press('Enter')
  assert.equal(await dateHeading.getAttribute('aria-expanded'), 'true')
  await nestedTask.waitFor()
  const nestedRow = nestedTask.locator('..')
  await nestedRow.getByRole('checkbox', { checked: false }).click()
  await nestedRow.getByRole('checkbox', { checked: true }).click()
  await nestedRow.getByRole('checkbox', { checked: false }).waitFor()
  await nestedTask.evaluate(el => {
    el.addEventListener('click', () => { el.dataset.scrollBeforeDetail = String(el.closest('.dnt-main').scrollTop) }, { once: true })
  })
  await nestedTask.click()
  const scrollTop = Number(await nestedTask.getAttribute('data-scroll-before-detail'))
  assert.ok(scrollTop > 0)
  const inspector = page.locator('.dnt-inspector')
  await inspector.getByRole('heading', { name: grandchild, exact: true }).waitFor()
  assert.equal(await inspector.getByRole('button', { name: '移动到清单', exact: true }).count(), 0)
  await inspector.locator('.note-breadcrumbs').getByRole('button', { name: parent, exact: true }).click()
  await inspector.getByRole('heading', { name: parent, exact: true }).waitFor()
  await inspector.getByRole('button', { name: '移动到清单', exact: true }).waitFor()
  await inspector.getByRole('button', { name: '返回清单', exact: true }).click()
  await inspector.waitFor({ state: 'hidden' })
  const restored = await list.evaluate(el => ({ top: el.scrollTop, focus: document.activeElement.textContent }))
  assert.equal(restored.focus, grandchild)
  assert.ok(Math.abs(restored.top - scrollTop) <= 1, `Expected list scroll offset ${scrollTop}, got ${restored.top}`)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await dateHeading.press('Space')
  await nestedTask.waitFor({ state: 'hidden' })
  assert.equal(await dateHeading.evaluate(el => getComputedStyle(document.getElementById(el.getAttribute('aria-controls'))).transitionProperty), 'none')
  await dateHeading.press('Enter')
  await nestedTask.waitFor()
  await page.emulateMedia({ reducedMotion: null })
}

async function main() {
  const root = resolve(__dirname, '..')
  const fixture = await mkdtemp(join(tmpdir(), 'kun-note-window-'))
  const renderer = join(fixture, 'out', 'renderer')
  const profile = join(fixture, 'profile')
  const notes = join(profile, 'daily-notes')
  let application
  try {
    await mkdir(renderer, { recursive: true })
    await mkdir(notes, { recursive: true })
    await symlink(join(root, 'out', 'preload'), join(fixture, 'out', 'preload'), 'junction')
    const builtRenderer = process.env.KUN_DAILY_NOTES_RENDERER_DIR ?? join(root, 'out', 'renderer')
    await symlink(join(builtRenderer, 'assets'), join(renderer, 'assets'), 'junction')
    await copyFile(join(builtRenderer, 'daily-notes.html'), join(renderer, 'daily-notes.html'))
    await writeFile(join(renderer, 'index.html'), `<!doctype html><title>Test workbench</title><script>
      window.__kunReceived = []
      window.__kunStartedThreads = []
      window.__kunDockedPayloads = []
      window.__kunOpenedLinks = []
      window.__kunSummaries = {}
      window.kunGui?.dailyNotes?.onCommand((cmd, reply) => {
        if (cmd.kind === 'send-to-kun') {
          window.__kunReceived.push(cmd.request)
          reply({ ok: true, roomId: 'room-kun', messageId: 'msg-1', agentLabel: '小Kun' })
        } else if (cmd.kind === 'start-thread') {
          window.__kunStartedThreads.push(cmd.request)
          reply({ ok: true, threadId: 'thr-direct-1', title: 'KunRepo' })
        } else if (cmd.kind === 'list-targets') {
          reply({
            activeWorkspaceRoot: '/workspace/KunRepo',
            projects: [{ root: '/workspace/KunRepo', label: 'KunRepo' }],
            threads: [{ id: 'thr-existing', title: '性能优化排查', workspaceRoot: '/workspace/KunRepo', workspaceLabel: 'KunRepo', status: 'running' }]
          })
        } else if (cmd.kind === 'dock-in-workbench') {
          window.__kunDockedPayloads.push(cmd.payload || {})
          reply(true)
        } else if (cmd.kind === 'open-link') {
          window.__kunOpenedLinks.push(cmd.url)
          reply(true)
        } else if (cmd.kind === 'watch-links') {
          const out = {}
          for (const url of cmd.urls) {
            out[url] = window.__kunSummaries[url] || (url.includes('dispatch/')
              ? { url, tone: 'running', statusText: '运行中 · Kun', detail: '正在执行测试' }
              : { url, tone: 'running', statusText: '小Kun处理中' })
          }
          reply(out)
        }
      })
    </script>`)
    await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'kun-note-test', main: 'main.cjs' }))
    await writeFile(join(notes, '2020-02-29.md'), '- [ ] Earlier task\n')
    await build({ stdin: { resolveDir: root, contents: `
      const { app, BrowserWindow } = require('electron')
      const { join } = require('node:path')
      const { registerDailyNotesIpc } = require('./src/main/daily-notes/window')
      const { DailyNotesStore } = require('./src/main/daily-notes/store')
      const originalSave = DailyNotesStore.prototype.save
      DailyNotesStore.prototype.save = async function (...args) {
        const pause = globalThis.nextDesktopNoteSave
        globalThis.nextDesktopNoteSave = undefined
        await pause
        return originalSave.apply(this, args)
      }
      app.setPath('userData', join(app.getAppPath(), 'profile'))
      app.whenReady().then(async () => {
        const out = join(app.getAppPath(), 'out')
        const owner = new BrowserWindow({ show: false, webPreferences: {
          preload: join(out, 'preload', 'index.cjs'), sandbox: true, contextIsolation: true
        } })
        registerDailyNotesIpc({ getMainWindow: () => owner, getAppearance: () => ({ locale: 'zh', theme: globalThis.noteTestTheme ?? 'light' }) })
        await owner.loadFile(join(out, 'renderer', 'index.html'))
      })
    ` }, platform: 'node', format: 'cjs', bundle: true, external: ['electron'], outfile: join(fixture, 'main.cjs') })
    application = await _electron.launch({
      executablePath: require('electron'), args: [fixture], env: scrubDesktopEnvironment(process.env)
    })
    const owner = await application.firstWindow()
    const open = async () => {
      const waiting = application.waitForEvent('window')
      await owner.evaluate(() => window.kunGui.openDailyNotes())
      const page = await waiting
      page.setDefaultTimeout(8_000)
      await page.locator('.note-overview .note-list-head button:enabled, .dnt-add input:enabled').first().waitFor()
      return page
    }
    const close = async page => {
      const closed = page.waitForEvent('close')
      await application.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/daily-notes.html')).close()
      })
      await closed
    }
    const selectedDay = page => page.locator('.daily-notes').getAttribute('data-selected-day')
    const openOriginal = async page => {
      await page.getByRole('button', { name: '查看日记原文', exact: true }).click()
      await page.getByRole('textbox', { name: '待办', exact: true }).waitFor()
    }
    const taskTitle = (page, title) => page.getByRole('button', { name: `${title}: 查看待办详情`, exact: true })
    const resizeNotes = (width, height) => application.evaluate(({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/daily-notes.html'))
      win.setSize(w, h)
      return win.getBounds()
    }, [width, height])
    const pickQuickDate = async (page, targetDay) => {
      await page.getByRole('button', { name: /^选择笔记日期:/ }).click()
      await page.getByRole('dialog', { name: '选择笔记日期' }).waitFor()
      await page.locator(`[data-quick-day="${targetDay}"]`).click()
      await page.waitForFunction(expected => document.querySelector('.daily-notes')?.dataset.selectedDay === expected, targetDay)
    }

    let page = await open()
    const day = await selectedDay(page)
    const todayFile = join(notes, day + '.md')
    const runtimeDir = process.env.KUN_DAILY_NOTES_RUNTIME_DIR ?? join(root, 'kun', 'dist')
    await page.getByText('今日暂无待办', { exact: true }).waitFor()
    if (process.argv.includes('--agent-edits')) {
      await checkAgentRollover(page, runtimeDir, notes, day)
      await page.locator('.note-current-rows').getByRole('checkbox', { name: '整理待办' }).waitFor()
      console.log('Agent rollover updated the open Electron notebook and preserved the source history and thread link.')
      return
    }
    await page.locator('.note-day-stream').getByRole('checkbox', { name: 'Earlier task' }).waitFor()
    const lightPaper = await listPaper(page)
    await resizeNotes(300, 600)
    await checkCompactListLayout(page, true)
    await resizeNotes(416, 600)
    await checkCompactListLayout(page, false)
    await page.getByRole('button', { name: '前一天', exact: true }).click()
    await page.getByText('这一天还没有待办', { exact: true }).waitFor()
    const inlineDay = await selectedDay(page)
    await checkCompactComposer(page)
    await page.getByRole('button', { name: '回到今天' }).click()
    await page.getByText('今日暂无待办', { exact: true }).waitFor()
    assert.equal(await readFile(join(notes, inlineDay + '.md'), 'utf8'), '- [x] 整理发布清单\n- [ ] 核对发布说明')
    await owner.evaluate(() => window.kunGui.openDailyNotes())
    assert.equal(application.windows().length, 2)
    assert.equal(await page.evaluate(() => typeof window.kunGui), 'undefined')
    const pinSupported = await page.evaluate(async () => (await window.kunDailyNotes.context()).canPin)
    if (pinSupported) {
      await page.getByRole('button', { name: '取消置顶' }).click()
      await page.getByRole('button', { name: '窗口置顶', exact: true }).waitFor()
    }
    await openOriginal(page)
    await page.getByRole('textbox').focus()
    const input = await application.context().newCDPSession(page)
    await input.send('Input.imeSetComposition', { text: '用户', selectionStart: 2, selectionEnd: 2 })
    await input.send('Input.imeSetComposition', { text: '用户反馈', selectionStart: 4, selectionEnd: 4 })
    await input.send('Input.insertText', { text: '用户反馈' })
    await input.detach()
    await page.getByRole('button', { name: '添加待办' }).click()
    await page.keyboard.insertText('跟进反馈')
    await page.getByRole('button', { name: '返回清单' }).click()
    assert.equal(await page.getByRole('textbox').count(), 0)
    assert.doesNotMatch(await page.locator('.note-overview').innerText(), /用户反馈/)
    await page.getByRole('checkbox', { name: '跟进反馈' }).check()
    assert.equal(await page.locator('.note-task-detail').count(), 0)

    // Date-picker popover: jump to saved historical date and back to today.
    await pickQuickDate(page, '2020-02-29')
    await page.getByRole('checkbox', { name: 'Earlier task' }).check()
    await pickQuickDate(page, day)
    await page.getByRole('checkbox', { name: '跟进反馈', checked: true }).waitFor()
    assert.equal(await readFile(todayFile, 'utf8'), '用户反馈\n- [x] 跟进反馈')
    assert.equal(await readFile(join(notes, '2020-02-29.md'), 'utf8'), '- [x] Earlier task\n')

    // Four-quadrant view: open uncategorized title, classify in detail, and drag between quadrants.
    await resizeNotes(540, 620)
    await page.getByRole('button', { name: '四象限' }).click()
    await taskTitle(page, '跟进反馈').click()
    await page.getByLabel('更改象限').selectOption('1')
    await page.getByRole('button', { name: '返回四象限' }).click()
    await page.locator('[data-quadrant="1"] .note-task-open').dragTo(page.locator('[data-quadrant="3"]'))
    await page.locator('[data-quadrant="3"] .note-task-open').waitFor()
    await page.getByRole('button', { name: '重要不紧急: 添加', exact: true }).click()
    const longTitle = '整理设计稿并验证 CodingWorkspaceConfigurationDefaults 下的窄窗交互'
    await page.getByRole('textbox', { name: '重要不紧急: 添加待办', exact: true }).fill(longTitle)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')

    const checkBoardLayout = async columns => {
      await page.waitForFunction(count => {
        const board = document.querySelector('.note-quadrants-grid')
        return board && getComputedStyle(board).gridTemplateColumns.split(' ').length === count
      }, columns)
      const boxes = await taskTitle(page, longTitle).evaluate(button => {
        const rect = element => element.getBoundingClientRect().toJSON()
        return {
          title: rect(button.querySelector('.note-task-title')),
          chevron: rect(button.querySelector('.note-task-chevron')),
          check: rect(button.previousElementSibling),
          row: rect(button.parentElement)
        }
      })
      assert.ok(boxes.check.right <= boxes.title.left && boxes.title.right <= boxes.chevron.left)
      assert.ok(boxes.chevron.right <= boxes.row.right && boxes.row.width > 0 && boxes.title.height <= 36)
      assert.equal(await page.locator('.note-overview .note-task-actions, .note-overview .note-link-group').count(), 0)
    }
    await checkBoardLayout(2)
    await resizeNotes(300, 300)
    await checkBoardLayout(1)
    const longTask = taskTitle(page, longTitle)
    // Clicking a title can scroll it again after a native window resize. Compare with the actual activation point.
    await longTask.evaluate(el => el.addEventListener('click', () => {
      el.dataset.scrollBeforeDetail = String(el.closest('.note-overview').scrollTop)
    }, { once: true }))
    await longTask.locator('.note-task-title').click()
    assert.equal(await page.locator('.note-task-detail h1').innerText(), longTitle)
    await page.keyboard.press('Escape')
    await longTask.waitFor()
    const beforeDetail = Number(await longTask.getAttribute('data-scroll-before-detail'))
    assert.ok(beforeDetail > 0)
    const restoredTop = await page.locator('.note-overview').evaluate(el => el.scrollTop)
    assert.ok(Math.abs(restoredTop - beforeDetail) <= 1, `Expected list scroll offset ${beforeDetail}, got ${restoredTop}`)
    assert.equal(await taskTitle(page, longTitle).evaluate(el => el === document.activeElement), true)

    // Hand task over from detail -> upgrades to kun://dispatch -> live completion -> 1-click check.
    await taskTitle(page, longTitle).click()
    await page.getByRole('button', { name: `${longTitle}: 交给小Kun` }).click()
    await page.getByRole('button', { name: /小Kun处理中/ }).waitFor()
    const sentItems = await owner.evaluate(() => window.__kunReceived)
    assert.equal(sentItems.length, 1)
    assert.equal(sentItems[0].items[0].text, longTitle)
    await owner.evaluate(async ({ targetDay, title }) => {
      await window.kunGui.dailyNotes.bindDispatchLink({
        day: targetDay,
        taskText: title,
        previousUrl: 'kun://room/room-kun?message=msg-1',
        roomId: 'room-kun',
        linkId: 'wbl-42',
        label: '小Kun'
      })
      const completedSummary = {
        url: 'kun://dispatch/room-kun/wbl-42',
        tone: 'completed',
        statusText: '已完成',
        detail: '回归测试全部通过',
        canMarkDone: true
      }
      window.__kunSummaries[completedSummary.url] = completedSummary
      window.kunGui.dailyNotes.publishLinkSummaries({
        [completedSummary.url]: completedSummary
      })
    }, { targetDay: day, title: longTitle })
    await page.getByRole('button', { name: /已完成 — 回归测试全部通过/ }).click()
    assert.deepEqual(await owner.evaluate(() => window.__kunOpenedLinks), ['kun://dispatch/room-kun/wbl-42'])
    await page.getByRole('button', { name: `${longTitle}: 勾选待办完成` }).click()
    await page.getByRole('checkbox', { name: longTitle, checked: true }).waitFor()
    await page.getByRole('button', { name: '返回四象限' }).click()

    // Workbench reverse appendTask hot-syncs into the open Daily Notes window.
    await owner.evaluate(async targetDay => {
      await window.kunGui.dailyNotes.appendTask({
        day: targetDay,
        text: '来自会话的待办',
        quadrant: 1,
        linkLabel: '会话',
        linkUrl: 'kun://thread/thr-99'
      })
    }, day)
    await page.getByRole('checkbox', { name: '来自会话的待办' }).waitFor()

    // Calendar month view: inspect bars, check task in day pane, and jump back to the list.
    await page.getByRole('button', { name: '日历' }).click()
    assert.equal(await page.locator('.note-month-cell').count(), 42)
    await page.getByRole('checkbox', { name: '来自会话的待办' }).check()
    await page.getByRole('button', { name: '打开清单' }).click()
    assert.equal(await taskTitle(page, '跟进反馈').locator('.note-quadrant').innerText(), 'III')
    assert.equal(await taskTitle(page, longTitle).locator('.note-quadrant').innerText(), 'II')

    const geometry = await resizeNotes(392, 512)
    await openOriginal(page)
    await page.getByRole('textbox').press('ControlOrMeta+End')
    await page.keyboard.insertText('\n备注！')
    await close(page)
    assert.equal(await readFile(todayFile, 'utf8'), [
      '用户反馈',
      '- [x] 跟进反馈 !3',
      `- [x] ${longTitle} [小Kun](kun://dispatch/room-kun/wbl-42) !2`,
      '- [x] 来自会话的待办 [会话](kun://thread/thr-99) !1',
      '备注！'
    ].join('\n'))
    page = await open()
    const restored = await application.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/daily-notes.html'))
      return { bounds: win.getBounds(), pinned: win.isAlwaysOnTop() }
    })
    assert.equal(restored.bounds.width, geometry.width)
    assert.equal(restored.bounds.height, geometry.height)
    if (pinSupported) {
      assert.deepEqual(restored.bounds, geometry)
      assert.equal(restored.pinned, false)
      await page.getByRole('button', { name: '窗口置顶', exact: true }).click()
      await page.getByRole('button', { name: '取消置顶' }).waitFor()
    }
    await application.evaluate(({ BrowserWindow }) => {
      const workbench = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/index.html'))
      workbench.show()
      workbench.focus()
    })
    await owner.waitForFunction(() => document.hasFocus())
    assert.equal(await page.evaluate(() => document.visibilityState), 'visible')

    // Keep a deliberately selected historical page in place across midnight, then test rollover!
    await pickQuickDate(page, '2020-02-29')
    await page.getByRole('checkbox', { name: 'Earlier task' }).waitFor()
    const tomorrow = new Date(day + 'T12:00:00')
    tomorrow.setDate(tomorrow.getDate() + 1)
    await page.clock.setFixedTime(tomorrow)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    assert.equal(await selectedDay(page), '2020-02-29')
    await page.getByRole('button', { name: '回到今天' }).click()
    await page.waitForFunction(previous => {
      const current = document.querySelector('.daily-notes')?.dataset.selectedDay
      return Boolean(current && current !== '2020-02-29' && current !== previous)
    }, day)
    const nextDay = await selectedDay(page)
    assert.notEqual(nextDay, day)
    await openOriginal(page)
    await page.getByRole('textbox').fill('- [ ] 跨日顺延待办 !1')
    const following = new Date(tomorrow)
    following.setDate(following.getDate() + 1)
    await page.clock.setFixedTime(following)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForFunction(previous => document.querySelector('.daily-notes')?.dataset.selectedDay !== previous, nextDay)
    assert.equal(await readFile(join(notes, nextDay + '.md'), 'utf8'), '- [ ] 跨日顺延待办 !1')

    // Rollover banner carries unfinished tasks from nextDay into following day.
    await page.getByRole('button', { name: '返回清单' }).click()
    await page.locator(`[data-stream-day="${nextDay}"]`).getByRole('button', { name: '顺延到今天' }).click()
    await page.locator('[aria-labelledby="note-list-label"]').getByRole('checkbox', { name: '跨日顺延待办' }).waitFor()
    assert.equal(await readFile(join(notes, nextDay + '.md'), 'utf8'), '')

    // Continuous day stream renders non-empty historical day (`day`) right below today.
    await page.locator(`[data-stream-day="${day}"]`).waitFor()

    // Detail: write task notes, start a direct session, and return to the same title.
    await taskTitle(page, '跨日顺延待办').click()
    await page.getByRole('button', { name: '编辑详情' }).click()
    await page.getByRole('textbox', { name: '任务说明' }).fill('- 根源分析说明')
    await page.waitForFunction(async targetDay => (await window.kunDailyNotes.read(targetDay)).markdown.includes('根源分析说明'),
      await selectedDay(page))
    await page.getByRole('button', { name: '完成编辑' }).click()
    assert.match(await page.locator('.note-detail-description').innerText(), /根源分析说明/)
    await page.getByRole('button', { name: '跨日顺延待办: 直接启动会话' }).click()
    await page.getByRole('dialog', { name: '从待办直接启动会话' }).waitFor()
    await page.getByRole('button', { name: '启动会话', exact: true }).click()
    await page.getByRole('button', { name: /小Kun处理中|KunRepo/ }).waitFor()
    const started = await owner.evaluate(() => window.__kunStartedThreads)
    assert.equal(started.length, 1)
    assert.match(started[0].prompt, /根源分析说明/)
    await page.getByRole('button', { name: '返回清单' }).click()
    assert.equal(await taskTitle(page, '跨日顺延待办').evaluate(el => el === document.activeElement), true)

    // Dock-to-workbench closes the floating window and forwards the active day to the main workbench.
    const followingDay = await selectedDay(page)
    const closedOnDock = page.waitForEvent('close')
    await page.getByRole('button', { name: '停靠到工作台' }).click()
    await closedOnDock
    const dockedPayloads = await owner.evaluate(() => window.__kunDockedPayloads)
    assert.equal(dockedPayloads[0]?.day, followingDay)
    const wbRead = await owner.evaluate(targetDay => window.kunGui.dailyNotes.read(targetDay), followingDay)
    assert.match(wbRead.markdown, /kun:\/\/thread\/thr-direct-1/)
    assert.match(wbRead.markdown, / {2}- 根源分析说明/)

    // The narrow toolbar must expose the real signed-out state without enabling sync.
    const legacyDay = '2020-02-28'
    const legacyFile = join(notes, legacyDay + '.md')
    const legacyTitle = '待归类的历史任务'
    const legacyChild = '保留原子任务'
    const legacyGrandchild = '保留二级子任务'
    const legacyText = [
      ...Array.from({ length: 24 }, (_, index) => `- [ ] 历史验收任务 ${index + 1}`),
      `- [ ] ${legacyTitle}`, `  - [ ] ${legacyChild}`, `    - [ ] ${legacyGrandchild}`, ''
    ].join('\n')
    await writeFile(legacyFile, legacyText)
    await application.evaluate(() => { globalThis.noteTestTheme = 'dark' })
    page = await open()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
    assert.notEqual(await listPaper(page), lightPaper)
    await resizeNotes(300, 280)
    const syncTrigger = page.locator('.ct-sync[data-phase="signed-out"]')
    const syncDialog = page.getByRole('dialog', { name: '当前未登录', exact: true })
    await syncTrigger.click()
    await syncDialog.getByText('当前未登录', { exact: true }).waitFor()
    const menu = await syncDialog.boundingBox()
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    assert.ok(menu && menu.x >= 0 && menu.x + menu.width <= viewport.width + 1)
    assert.ok(menu.y >= 0 && menu.y + menu.height <= viewport.height + 1)
    await page.keyboard.press('Escape')
    await syncDialog.waitFor({ state: 'hidden' })
    assert.equal(await syncTrigger.evaluate(el => el === document.activeElement), true)

    const compactBounds = await resizeNotes(416, 600)
    const displayWidth = await application.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/daily-notes.html'))
      return screen.getDisplayMatching(win.getNormalBounds()).workArea.width
    })
    await page.getByRole('button', { name: '展开桌面待办' }).click()
    if (displayWidth >= 720) {
      const layout = displayWidth >= 1024 ? 'wide' : 'medium'
      await page.locator(`.dnt-shell[data-layout="${layout}"]`).waitFor()
      assert.equal(application.windows().length, 2)
      assert.equal(await page.locator('.dnt-side:visible').count(), 1)
      assert.equal(await page.locator('.dnt-inspector:visible').count(), 0)
      await page.locator('.ct-sync[data-phase="signed-out"]').click()
      await page.getByRole('dialog', { name: '当前未登录', exact: true }).getByText('当前未登录', { exact: true }).waitFor()
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: '管理清单和分组' }).click()
      let dialog = page.getByRole('dialog', { name: '管理清单和分组' })
      await dialog.getByRole('button', { name: '新建分组' }).click()
      dialog = page.getByRole('dialog', { name: '新建分组' })
      await dialog.getByLabel('名称').fill('项目')
      await dialog.getByRole('button', { name: '保存', exact: true }).click()
      dialog = page.getByRole('dialog', { name: '管理清单和分组' })
      await dialog.getByRole('button', { name: '新建清单' }).click()
      dialog = page.getByRole('dialog', { name: '新建清单' })
      await dialog.getByLabel('名称').fill('验收清单')
      await dialog.getByRole('combobox', { name: /^分组/ }).selectOption({ label: '项目' })
      await dialog.getByRole('button', { name: '保存', exact: true }).click()
      dialog = page.getByRole('dialog', { name: '管理清单和分组' })
      await dialog.getByRole('button', { name: '关闭', exact: true }).click()

      await page.locator('.dnt-side').getByRole('button', { name: '所有清单' }).click()
      await checkDesktopOutline(page, { day: legacyDay, parent: legacyTitle, child: legacyChild, grandchild: legacyGrandchild })
      await page.locator('.dnt-task-button').filter({ hasText: legacyTitle }).click()
      assert.equal(await readFile(legacyFile, 'utf8'), legacyText)
      await page.getByRole('button', { name: '移动到清单', exact: true }).click()
      await page.getByRole('dialog', { name: '移动到清单' }).getByRole('button', { name: '验收清单', exact: true }).click()
      await page.locator('.dnt-field').filter({ hasText: '验收清单' }).waitFor()

      await page.getByRole('button', { name: '编辑标签', exact: true }).click()
      const tags = page.getByRole('dialog', { name: '编辑标签' })
      for (const label of ['重点', '需跟进']) {
        await tags.getByRole('searchbox', { name: '搜索任务标签' }).fill(label)
        await tags.getByRole('button', { name: `新建并选中「${label}」`, exact: true }).click()
        await tags.getByRole('checkbox', { name: label, exact: true, checked: true }).waitFor()
      }
      await page.keyboard.press('Escape')

      const metadata = JSON.parse(await readFile(join(notes, 'daily-notes-organization.json'), 'utf8'))
      const list = metadata.lists.find(item => item.name === '验收清单')
      assert.ok(list?.groupId && metadata.groups.some(group => group.id === list.groupId && group.name === '项目'))
      const filed = await readFile(legacyFile, 'utf8')
      const id = filed.match(/<!--kun:todo=([0-9a-f-]+)-->/)?.[1]
      assert.ok(id)
      assert.equal(filed.replace(` <!--kun:todo=${id}-->`, ''), legacyText)
      assert.equal(metadata.tasks[id].listId, list.id)
      const tagNames = metadata.tags.filter(tag => metadata.tasks[id].tagIds.includes(tag.id)).map(tag => tag.name).sort()
      assert.deepEqual(tagNames, ['重点', '需跟进'].sort())

      await close(page)
      page = await open()
      await page.locator(`.dnt-shell[data-layout="${layout}"]`).waitFor()
      await page.locator('.dnt-side').getByRole('button', { name: /^验收清单/ }).click()
      const task = page.locator('.dnt-task-button').filter({ hasText: legacyTitle })
      await task.getByText('重点', { exact: true }).waitFor()
      await task.getByText('需跟进', { exact: true }).waitFor()
      await page.getByRole('button', { name: '收起为速记' }).click()
      await page.locator('.note-overview').waitFor()
      const collapsed = await application.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/daily-notes.html')).getNormalBounds()
      })
      assert.deepEqual(collapsed, compactBounds)
      console.log(`Daily notes ${layout} window passed: outline disclosure, return focus, signed-out sync, lists, legacy adoption, tags, reopen and collapse.`)
    } else {
      await page.getByRole('alert').filter({ hasText: /屏幕|显示器/ }).waitFor()
      console.log('Daily notes desktop expansion unavailable on this narrow display; classification UI not exercised.')
    }
    await close(page)

    // Reopen standalone window for final flush-on-quit check.
    page = await open()
    await pickQuickDate(page, day)
    await page.getByRole('checkbox', { name: '跟进反馈' }).waitFor()
    await openOriginal(page)

    // Pause the desktop autosave while the real Kun remote service writes in another process.
    await application.evaluate(() => {
      globalThis.nextDesktopNoteSave = new Promise(resolve => { globalThis.resumeDesktopNoteSave = resolve })
    })
    const stale = await page.evaluate(targetDay => window.kunDailyNotes.read(targetDay), day)
    await page.getByRole('textbox').press('ControlOrMeta+End')
    await page.keyboard.insertText('\n本地草稿')
    await page.getByText('保存中…', { exact: true }).waitFor()
    const remoteWriter = pathToFileURL(join(runtimeDir, 'remote', 'daily-notes', 'service.js')).href
    await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
      const [moduleUrl, dailyNotesDir, day, revision] = process.argv.slice(1)
      const { RemoteDailyNotes } = await import(moduleUrl)
      const remote = new RemoteDailyNotes({ dailyNotesDir, threadService: { getMetadata: async () => null } })
      const page = await remote.get(day)
      const task = page.tasks.find(task => task.title === '跟进反馈')
      if (!task?.done) throw new Error('Expected a completed task')
      const params = { day, line: task.line, expectedRevision: revision, done: false }
      const method = 'daily.notes.update'
      await remote.preflight(method, params)
      const result = await remote.dispatch({ call: { method, requestId: 'remote-check' } }, params)
      if (result.page.tasks.find(candidate => candidate.line === task.line)?.done !== false) {
        throw new Error('Remote update did not persist')
      }
    `, remoteWriter, notes, day, stale.revision], { timeout: 10_000 })
    await application.evaluate(() => globalThis.resumeDesktopNoteSave())
    await page.getByRole('alert').filter({ hasText: '草稿仍保留' }).waitFor()
    assert.match(await page.getByRole('textbox').textContent(), /本地草稿/)
    assert.match(await readFile(todayFile, 'utf8'), /- \[ \] 跟进反馈/)

    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.__copiedDraft = text } } })
    })
    await page.getByRole('button', { name: '复制草稿并载入最新版' }).click()
    await page.getByRole('checkbox', { name: '跟进反馈', checked: false }).waitFor()
    assert.match(await page.evaluate(() => window.__copiedDraft), /本地草稿/)

    await checkAgentRollover(page, runtimeDir, notes, day)

    await page.getByRole('textbox').press('ControlOrMeta+End')
    await page.keyboard.insertText('保存')
    await application.close()
    application = null
    assert.match(await readFile(todayFile, 'utf8'), /保存$/)
    console.log('Daily notes passed: compact list at 300/416px, light/dark, inline entry and focus, singleton, IME, checkbox, date-picker, stream, focus-drilldown, direct-session, dock-bridge, quadrants, calendar, Kun handoff, live link sync, reverse append, rollover, midnight, close, geometry, pin, cross-process save conflicts, draft recovery and quit.')
  } finally {
    if (application) {
      await application.evaluate(({ app }) => app.exit()).catch(() => undefined)
      await application.close().catch(() => undefined)
    }
    await rm(fixture, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
