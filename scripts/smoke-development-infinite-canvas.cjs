'use strict'

const assert = require('node:assert/strict')
const { mkdir, readFile, realpath, writeFile } = require('node:fs/promises')
const { join } = require('node:path')

// Run only from smoke-development-ade.cjs, with its disposable profile,
// workspace and loopback model. The only stub here is the native directory UI.
async function runInfiniteCanvasFlow({ page, capture, poll, workspaceRoot, modelFixture, application, resize }) {
  const root = await realpath(workspaceRoot)
  const docs = join(root, 'docs')
  await mkdir(docs)
  const checkModePill = async id => {
    const pill = page.locator('[data-workspace-mode-trigger]:visible').first()
    const label = pill.locator('.kun-mode-tab-label')
    assert(await label.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1),
      `the selected ${id} label should fit without truncation`)
    if (await pill.getAttribute('data-workspace-mode-compact')) {
      assert(await pill.locator(`.kun-mode-tab-icon[data-workspace-mode="${id}"]`).isVisible())
      return
    }
    const actual = await pill.evaluate(el => {
      const buttons = [...el.querySelectorAll('[role=tab]')]
      return {
        icons: buttons.map(button => {
          const icon = button.querySelector('.kun-mode-tab-icon')
          return icon?.getBoundingClientRect().width > 0 ? icon.dataset.kubaiIcon : null
        }),
        labeled: buttons.filter(button => button.innerText.trim()).map(button => button.dataset.workspaceMode),
        overflow: el.scrollWidth > el.clientWidth + 1
      }
    })
    assert.deepEqual(actual, {
      icons: ['code', 'briefcase', 'messages-square', 'shapes'], labeled: [id], overflow: false
    }, `only the active ${id} tab should show text; all mode icons must remain visible`)
  }
  // Compare the rendered surfaces in the same window, including the tint that
  // translucent themes use for row states. A display:contents wrapper still
  // changes which CSS child selectors match.
  const leftPalette = async () => {
    const left = page.locator('[data-workbench-left-sidebar]:visible .ds-sidebar-shell')
    await left.locator('.sidebar-project-header, .ic-folder-parent').first().waitFor()
    return left.evaluate(el => {
      const frame = getComputedStyle(el)
      const color = selector => getComputedStyle(el.querySelector(selector)).color
      return {
        background: frame.backgroundColor, image: frame.backgroundImage, border: frame.borderRightWidth,
        divider: frame.getPropertyValue('--ds-sidebar-divider'),
        hover: frame.getPropertyValue('--ds-sidebar-row-hover'),
        selection: frame.getPropertyValue('--ds-sidebar-row-active'),
        ring: frame.getPropertyValue('--ds-sidebar-row-ring'),
        heading: color('.sidebar-projects-title, .ic-section-heading .ds-sidebar-section-header > span'),
        folder: color('.sidebar-project-header > span, .ic-folder-parent > span'),
        icon: color('.sidebar-project-header > svg, .ic-folder-parent > svg')
      }
    })
  }
  const mode = async id => {
    const tab = page.locator(`button[data-workspace-mode="${id}"]:visible`).first()
    if (!await tab.isVisible() && await page.locator('.kun-mode-compact:visible').count()) {
      await page.locator('.kun-mode-compact:visible > button').first().click()
    }
    await tab.click()
    await page.locator(`[data-workspace-mode-trigger][data-workspace-mode="${id}"]:visible`).first().waitFor()
    await checkModePill(id)
  }
  const shell = page.locator('.ic-shell:visible')
  const active = async path => poll(async () => await shell.getAttribute('data-directory') === path,
    10_000, 'canvas selected the requested directory')
  const pick = async path => {
    await application.evaluate(({ dialog }, folder) => {
      const original = dialog.showOpenDialog
      dialog.showOpenDialog = async (...args) => {
        if (args.at(-1)?.title !== 'Select working directory') return original.apply(dialog, args)
        dialog.showOpenDialog = original
        return { canceled: false, filePaths: [folder] }
      }
    }, path)
    await page.locator('.ic-section-heading button').click()
    await active(path)
  }
  const add = async index => {
    await shell.locator('.ic-head .ic-primary').click()
    await shell.locator('.ic-kind').nth(index).click()
  }
  if (process.argv.includes('--connections-only')) {
    await mode('canvas')
    await shell.waitFor()
    if (await shell.getAttribute('data-directory') !== root) await pick(root)
    await resize(1370, 870)
    return exerciseConnections({ shell, page, application, add, poll, capture, modelFixture, root })
  }
  const code = page.locator('.ds-composer-textarea:visible').first()
  const activeCodeId = () => page.evaluate(() => document.querySelector('[data-active-thread-id]')?.dataset.activeThreadId ?? null)
  await code.waitFor()
  await checkModePill('chat')
  await capture('canvas-entry')
  const codePalette = await leftPalette()
  await code.fill('Code-only draft')
  const initialCodeId = await activeCodeId()
  await mode('canvas')
  await shell.waitFor()
  if (await shell.getAttribute('data-directory') !== root) await pick(root)
  await resize(1280, 800)
  await shell.locator('.ic-welcome').waitFor()
  await capture('canvas-empty')
  assert.deepEqual(await leftPalette(), codePalette, 'Canvas and Code should use the same sidebar palette')
  assert.deepEqual(await shell.locator('[data-launch]').evaluateAll(buttons => buttons.map(b => b.dataset.launch)),
    ['browser', 'terminal', 'agent', 'file'])
  await shell.locator('[data-launch=browser]').click()
  const address = shell.locator('.canvas-browser-bar input')
  const url = `${modelFixture.baseUrl}/models`
  await address.fill(url)
  await address.press('Enter')
  const guest = shell.locator('webview')
  await guest.waitFor()
  await poll(() => guest.evaluate(view => {
    try { return view.getURL() === view.src && !view.isLoading() } catch { return false }
  }), 15_000, 'browser loaded the offline fixture')
  assert.equal(await guest.evaluate(view => view.getURL()), url)
  const guestId = await guest.evaluate(view => view.getWebContentsId())
  // Observe only the identifiers for the two shells started in this fixture.
  const sessions = await page.evaluateHandle(() => {
    const ids = new Set()
    window.kunGui.onTerminalData(({ sessionId }) => {
      if (sessionId.includes(':canvas:')) ids.add(sessionId)
    })
    return ids
  })
  const processInfo = ids => page.evaluate(keys => Promise.all(keys.map(id => window.kunGui.getTerminalProcessInfo(id))), ids)
  await add(1)
  const terminal = shell.locator('.canvas-terminal')
  const text = () => terminal.locator('.xterm-rows').innerText()
  const command = async value => {
    await terminal.locator('.xterm-helper-textarea').focus()
    await page.keyboard.type(value)
    await page.keyboard.press('Enter')
  }
  await poll(async () => (await text()).trim().length > 0, 20_000, 'interactive shell started')
  const windows = process.platform === 'win32'
  await command(windows ? "$env:CANVAS_TEST='live'; if (Test-Path baseline.txt) {echo ('ROOT' + 'OK')}" :
    "CANVAS_TEST=live; test -f baseline.txt && printf 'ROOT%s\\n' OK")
  await poll(async () => (await text()).includes('ROOTOK'), 10_000, 'PTY in original workspace')
  await add(2)
  const draft = shell.locator('.canvas-agent textarea')
  await shell.locator('.canvas-agent-new').click()
  await draft.fill('Reply briefly.')
  await shell.locator('.canvas-agent-submit').click()
  await poll(async () => (await shell.locator('.canvas-agent-log').innerText()).includes('Done.'),
    30_000, 'the isolated runtime returned the offline reply')
  await draft.fill('Canvas-only draft')
  const boxes = await shell.locator('.ic-card').evaluateAll(cards => cards.map(card => card.getBoundingClientRect().toJSON()))
  assert.equal(boxes.length, 3)
  for (const [i, box] of boxes.entries()) {
    for (const other of boxes.slice(i + 1)) {
      assert(box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top,
        'initial three windows should not overlap')
    }
  }
  const view = () => shell.locator('.ic-world').evaluate(node => node.style.transform)
  await capture('canvas-three-windows')
  const rails = () => page.locator('.ic-rail:visible').evaluateAll(nodes => nodes.map(n => n.clientWidth))
  const checkRightEdge = async () => {
    const [panel, rail, frame] = await Promise.all([
      shell.locator('.ic-inspector').boundingBox(),
      shell.locator('.ds-workbench-side-rail').boundingBox(),
      shell.boundingBox()
    ])
    assert(panel && rail && frame)
    assert(Math.abs(panel.x + panel.width - rail.x) < 2, 'inspector opens immediately left of the tool rail')
    assert(Math.abs(rail.x + rail.width - frame.x - frame.width) < 2, 'rail stays on the outer edge')
  }
  await checkRightEdge()
  const strip = shell.locator('.ds-workbench-side-rail')
  const tools = strip.locator('.ds-side-rail-button')
  const tabs = page.locator('.ic-inspector .ds-right-tab')
  await tools.nth(1).click()
  assert.equal(await tabs.count(), 2)
  assert.equal(await tools.nth(1).getAttribute('aria-pressed'), 'true')
  await capture('canvas-links')
  await tabs.last().locator('.ds-right-tab__close').click()
  assert.equal(await tools.first().getAttribute('aria-pressed'), 'true')
  await strip.locator('.kun-rail-toggle').click()
  await shell.locator('.kun-rail-reopen').click()
  await strip.waitFor()
  const sizes = await rails()
  assert.equal(sizes.length, 2)
  const divider = await page.locator('[data-ic-resize]').boundingBox()
  await page.mouse.move(divider.x + divider.width / 2, divider.y + 120)
  await page.mouse.down()
  await page.mouse.move(divider.x - 46, divider.y + 120, { steps: 6 })
  await page.mouse.up()
  const resized = await rails()
  assert(resized[1] > sizes[1])
  await checkRightEdge()
  // A pointer-up can precede the ResizeObserver update for the final drag step.
  // Measure the live window bounds, not an intermediate transform from the drag.
  const waitForOverview = () => poll(() => shell.locator('.ic-stage').evaluate(stage => {
    const area = stage.getBoundingClientRect()
    const cards = [...stage.querySelectorAll('.ic-card')].map(el => el.getBoundingClientRect())
    return ['left', 'top'].every((edge, i) => {
      const end = i ? 'bottom' : 'right'
      const startGap = Math.min(...cards.map(c => c[edge])) - area[edge]
      const endGap = area[end] - Math.max(...cards.map(c => c[end]))
      return startGap > 0 && endGap > 0 && Math.abs(startGap - endGap) < 1
    })
  }), 3000, 'all three windows fitted and centered in the current viewport')
  await waitForOverview()
  const priorView = await view()
  const liveLog = await shell.locator('.canvas-agent-log').elementHandle()
  const liveTerminal = await terminal.locator('.xterm').elementHandle()
  const selectedName = await shell.locator('.ic-selection strong').innerText()
  assert((await shell.locator('.ic-list [aria-current]').innerText()).includes(selectedName))
  const cardStyles = () => shell.locator('.ic-card').evaluateAll(cards => cards.map(card => card.style.cssText))
  const beforeShow = await cardStyles()
  await shell.locator('.ic-present').click()
  assert.deepEqual(await rails(), [])
  assert.equal(await shell.locator('.ic-toolbar, .ic-resize, .ds-workbench-side-rail').count(), 0)
  assert(await shell.evaluate(el => getComputedStyle(el).borderRadius === '0px' && getComputedStyle(el).margin === '0px'))
  await waitForOverview()
  const showView = await view()
  await capture('canvas-present')
  const stageRect = await shell.locator('.ic-stage').boundingBox()
  await page.mouse.move(stageRect.x + 9, stageRect.y + 14)
  await page.mouse.down()
  await page.mouse.move(stageRect.x + 36, stageRect.y + 51, { steps: 5 })
  await page.mouse.up()
  assert.notEqual(await view(), showView, 'presentation has its own movable viewport')
  await shell.locator('.ic-present-fit').click()
  assert.equal(await view(), showView, 'Fit all restores the presentation camera')
  await page.mouse.move(stageRect.x + 9, stageRect.y + 14)
  await page.mouse.wheel(0, -90)
  await poll(async () => await view() !== showView, 3000, 'presentation zoom')
  const zoomed = await view()
  await shell.locator('.ic-title strong').first().dblclick()
  assert(await liveLog.evaluate(el => el.isConnected), 'focus must not remount peer conversations')
  await page.keyboard.press('ArrowLeft')
  assert.equal(await shell.locator('.ic-focus-nav span').innerText(), '3 / 3')
  assert((await shell.locator('.ic-show-head strong').innerText()).includes(selectedName))
  assert.equal(await shell.locator('.ic-title:visible, .canvas-agent-composer:visible').count(), 0)
  const focused = await shell.locator('[data-spotlight=true]').boundingBox()
  assert(focused.width > stageRect.width * .94 && focused.height > stageRect.height * .94, 'focus fills the stage')
  await capture('canvas-present-focus')
  await page.keyboard.press('Escape')
  assert.equal(await shell.locator('.ic-focus-nav').count(), 0)
  assert.deepEqual(await rails(), [])
  assert.equal(await view(), zoomed, 'leaving focus restores the presentation zoom')
  await page.keyboard.press('0')
  assert.equal(await view(), showView)
  await page.keyboard.press('Escape')
  assert.deepEqual(await rails(), resized)
  await waitForOverview()
  assert.equal(await view(), priorView, 'return to the exact fitted view after resizing the sidebar')
  assert.deepEqual(await cardStyles(), beforeShow, 'presentation must not move, resize or restack editing windows')
  assert(await liveLog.evaluate(el => el.isConnected) && await liveTerminal.evaluate(el => el.isConnected))
  await liveLog.dispose()
  await liveTerminal.dispose()
  assert.equal(await draft.inputValue(), 'Canvas-only draft')
  assert.equal(await guest.evaluate(web => web.getWebContentsId()), guestId)
  assert((await text()).includes('ROOTOK'))
  await shell.locator('.ic-inspector-toggle').click()
  assert.deepEqual(await rails(), sizes.slice(0, 1))
  await shell.locator('.ic-present').click()
  await shell.locator('.ic-present[aria-pressed=true]').click()
  assert.deepEqual(await rails(), sizes.slice(0, 1), 'a closed inspector stays closed after the show')
  await shell.locator('.ic-inspector-toggle').click()
  assert.deepEqual(await rails(), resized)
  await waitForOverview()
  await exerciseWorkspace({ page, shell, view, draft, resize, capture, checkModePill, checkRightEdge })
  await exerciseInk({ page, shell, view, draft, capture, address, url, guest, poll })
  const originalView = await view()
  await pick(docs)
  await shell.locator('.ic-welcome').waitFor()
  assert.equal(await shell.locator('.ic-card').count(), 0)
  await shell.locator('.ic-head .ic-primary').click()
  await shell.locator('.ic-kind').nth(1).waitFor()
  await capture('canvas-docs-add')
  await page.keyboard.press('ArrowDown')
  assert(await shell.locator('.ic-kind').nth(1).evaluate(button => document.activeElement === button))
  await page.keyboard.press('Enter')
  await poll(async () => (await text()).trim().length > 0, 20_000, 'second shell started')
  await command(windows ? "if ((Split-Path -Leaf $PWD) -eq 'docs') {echo ('DOCS' + 'OK')}" :
    "test \"${PWD##*/}\" = docs && printf 'DOCS%s\\n' OK")
  await poll(async () => (await text()).includes('DOCSOK'), 10_000, 'PTY in second workspace')
  await mode('chat')
  await code.waitFor()
  assert.equal(await code.inputValue(), 'Code-only draft')
  assert.equal(await activeCodeId(), initialCodeId, 'a canvas conversation must not claim the Code draft')
  assert.equal(await page.getByText('Reply briefly.', { exact: true }).isVisible(), false)
  await capture('canvas-code-draft')
  await mode('canvas')
  await active(docs)
  await capture('canvas-docs-return')
  assert.deepEqual(await leftPalette(), codePalette, 'Returning to a different canvas folder keeps the Code palette')
  for (const other of ['write', 'chats']) {
    await mode(other)
    await shell.waitFor({ state: 'hidden' })
    await mode('canvas')
    await active(docs)
    assert((await text()).includes('DOCSOK'))
  }
  const sessionIds = await sessions.evaluate(ids => [...ids])
  assert.equal(sessionIds.length, 2)
  assert((await processInfo(sessionIds)).every(Boolean), 'both PTYs should remain live across modes')
  await exerciseGestures(page, shell, view)
  const docsView = await view()
  await page.locator('.ic-folder').filter({ hasText: 'ade with spaces-' }).click()
  await active(root)
  assert.equal(await view(), originalView)
  assert.equal(await draft.inputValue(), 'Canvas-only draft')
  assert.equal(await guest.evaluate(view => view.getWebContentsId()), guestId)
  await command(windows ? "echo ('PTY' + $env:CANVAS_TEST)" : 'echo "PTY$CANVAS_TEST"')
  await poll(async () => (await text()).includes('PTYlive'), 10_000, 'same shell process after switching')
  await add(3)
  await shell.locator('.ic-file-body button[title="baseline.txt"]').click()
  assert.equal((await shell.locator('.ic-file-body pre').innerText()).trim(), 'baseline')
  await shell.locator('[data-kind=file] .ic-title button').nth(1).click()
  await shell.locator('.ic-sheet .ic-primary').click()
  assert.equal(await draft.inputValue(), 'Canvas-only draft')
  await shell.locator('.ic-references [data-mode=once]').waitFor()
  assert.match(await shell.locator('.ic-references button').first().getAttribute('title'), /baseline\.txt/u)
  await shell.locator('.ic-save[data-status=saved]').waitFor()
  await capture('canvas-reference')
  await page.reload()
  await poll(async () => (await processInfo(sessionIds)).every(info => info === null),
    10_000, 'unloaded canvas released both old PTYs')
  await page.locator('[data-workspace-mode-trigger]:visible').first().waitFor()
  if (!await shell.isVisible()) await mode('canvas')
  await active(root)
  assert.equal(await shell.locator('.ic-card').count(), 4)
  const restoredInk = shell.locator('[data-kind=browser] .ic-ink polyline')
  assert.equal(await restoredInk.count(), 2, 'reload preserves the browser annotations')
  assert.equal(await restoredInk.last().getAttribute('stroke'), '#3976ed')
  assert.equal(await restoredInk.last().getAttribute('stroke-width'), '6')
  assert.equal(await draft.inputValue(), 'Canvas-only draft')
  await shell.locator('.ic-references [data-paused=true]').waitFor()
  await shell.locator('.ic-start button').waitFor()
  assert.equal(await terminal.count(), 0, 'reopening a canvas must not start a process')
  await page.locator('.ic-folder').filter({ hasText: 'docs' }).click()
  await active(docs)
  assert.equal(await view(), docsView)
  assert.equal(await shell.locator('.ic-ink polyline').count(), 1)
  return ['Code and canvas share the same left sidebar surface, row states, text and icon colors',
    'Full-bleed presentation, independent pan/zoom, window focus, live instances and sidebar restoration',
    'Quick launch, keyboard search, selection, alignment, drag cancel and safe layout undo',
    'Automatic overview fit at 960 × 640, unchanged manual viewport and compact controls',
    'Drawing palette, constrained shapes, cancellable erasing, undo and redo, page isolation and reload',
    'Work and Chats roundtrips, gesture editing and PTY disposal', 'Independent Code and canvas drafts',
    'Live webview and PTY preserved across folders and modes',
    'Offline Agent reply, file preview, independent attachment and inactive links on reload']
}

async function exerciseWorkspace({ page, shell, view, draft, resize, capture, checkModePill, checkRightEdge }) {
  const titles = shell.locator('.ic-title strong')
  const current = page.locator('.ic-side .ic-list [aria-current]')
  const stage = shell.locator('.ic-stage')
  const positions = () => shell.locator('.ic-card').evaluateAll(list => list.map(el => el.style.transform))
  const start = await positions()
  const original = await view()
  // Shortcuts must not steal characters while typing into a live session.
  await draft.evaluate(el => el.setSelectionRange(el.value.length, el.value.length))
  await draft.pressSequentially('hfpvl01')
  assert.equal(await draft.inputValue(), 'Canvas-only drafthfpvl01')
  await draft.fill('Canvas-only draft')
  assert.equal(await current.getAttribute('title'), await titles.nth(2).getAttribute('title'))
  const terminal = shell.locator('[data-kind=terminal]')
  const map = page.locator('.ic-map-plane:visible')
  const toggle = page.locator('.ic-map button[aria-expanded]')
  assert.equal(await map.locator('[data-map-id]').count(), 3)
  await toggle.click()
  await map.waitFor({ state: 'hidden' })
  await toggle.click()
  const rect = await map.boundingBox()
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * .62, rect.y + rect.height * .56, { steps: 4 })
  assert.notEqual(await view(), original)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await view(), original, 'cancel map drag')
  await map.press('ArrowRight')
  assert.notEqual(await view(), original)
  await map.locator('[data-map-id]').first().click()
  assert.equal(await shell.locator('[data-kind=browser]').getAttribute('data-selected'), 'true')
  await page.locator('.ic-map button[aria-label]').click()
  assert.equal(await view(), original)
  await titles.nth(2).dblclick()
  const nav = shell.locator('.ic-focus-nav')
  await nav.locator('button').last().click()
  assert.equal(await nav.locator('span').innerText(), '1 / 3')
  await page.keyboard.press('ArrowRight')
  assert.equal(await terminal.getAttribute('aria-hidden'), 'false')
  await capture('canvas-focus')
  await nav.locator('button').last().click()
  await draft.press('ArrowLeft')
  assert.equal(await nav.locator('span').innerText(), '3 / 3')
  await nav.locator('button').first().click()
  await page.keyboard.press('Escape')
  await map.waitFor()
  assert.equal(await view(), original)
  assert.deepEqual(await positions(), start)
  assert.equal(await draft.inputValue(), 'Canvas-only draft')
  const title = await terminal.locator('.ic-title strong').boundingBox()
  const x = title.x + 14, y = title.y + title.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 38, y + 3, { steps: 5 })
  await shell.locator('.ic-horizontal').waitFor()
  await shell.locator('.ic-metrics').waitFor()
  assert.equal(await current.getAttribute('title'), await titles.nth(1).getAttribute('title'))
  await capture('canvas-align')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.deepEqual(await positions(), start, 'Escape rolls back the drag')
  assert.equal(await shell.locator('.ic-guide').count(), 0)
  await page.keyboard.down('Alt')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 46, y + 3, { steps: 4 })
  assert.equal(await shell.locator('.ic-guide').count(), 0, 'Alt bypasses snapping')
  await page.mouse.up()
  await page.keyboard.up('Alt')
  const moved = await positions()
  assert.notDeepEqual(moved, start)
  await shell.locator('.ic-arrange[data-undo=false]').click()
  assert.notDeepEqual(await positions(), moved)
  await draft.fill('New edit after tidy')
  await shell.locator('.ic-arrange[data-undo=true]').click()
  assert.equal(await draft.inputValue(), 'New edit after tidy')
  assert.deepEqual(await positions(), moved)
  assert.equal(await view(), original)
  await draft.fill('Canvas-only draft')
  await stage.focus()
  await page.keyboard.press('f')
  const search = shell.getByRole('combobox')
  await search.fill('not-a-window')
  assert.equal(await shell.getByRole('option').count(), 0)
  await search.fill('')
  await search.press('ArrowDown')
  await capture('canvas-find')
  await search.press('Enter')
  assert.equal(await terminal.getAttribute('data-selected'), 'true')
  assert.equal(await current.getAttribute('title'), await titles.nth(1).getAttribute('title'))
  await stage.focus()
  await page.keyboard.press('p')
  await page.keyboard.down('Space')
  await shell.locator('.ic-stage[data-tool=pan]').waitFor()
  await page.keyboard.up('Space')
  await shell.locator('.ic-stage[data-tool=pen]').waitFor()
  await page.keyboard.press('v')
  await page.keyboard.press('Minus')
  await page.keyboard.press('1')
  assert.equal(await shell.locator('.ic-percent').innerText(), '100%')
  const manual = await view()
  await shell.locator('.ic-present').click()
  assert.notEqual(await view(), manual)
  await terminal.locator('.ic-title strong').dblclick()
  await shell.locator('.ic-focus-nav').waitFor()
  await shell.locator('.ic-present[aria-pressed=true]').click()
  assert.equal(await shell.locator('.ic-focus-nav').count(), 0)
  assert.equal(await view(), manual, 'exiting directly from focus preserves a manual view')
  await resize(1120, 720)
  await page.waitForFunction(() => innerWidth <= 1120)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await view(), manual, 'resizing must not reset a manually positioned view')
  await stage.focus()
  await page.keyboard.press('0')
  const fitted = await view()
  assert.notEqual(fitted, manual)
  await resize(960, 640)
  await page.waitForFunction(prev => innerWidth <= 960 &&
    document.querySelector('.ic-shell:not([inert]) .ic-world').style.transform !== prev, fitted)
  assert.deepEqual(await positions(), moved, 'auto-fit does not rearrange windows')
  const layout = await shell.evaluate(el => {
    const stage = el.querySelector('.ic-stage').getBoundingClientRect()
    const cards = [...el.querySelectorAll('.ic-card')].map(c => c.getBoundingClientRect())
    return {
      visible: cards.every(c => c.left >= stage.left && c.right <= stage.right && c.top >= stage.top && c.bottom <= stage.bottom),
      overflow: ['.ic-head', '.ic-toolbar'].filter(selector => {
        const node = el.querySelector(selector)
        return node.scrollWidth > node.clientWidth + 1
      })
    }
  })
  assert.deepEqual(layout, { visible: true, overflow: [] })
  await shell.locator('.ic-arrange').click()
  await checkModePill('canvas')
  await capture('canvas-narrow')
  await shell.locator('.ic-inspector-toggle').click()
  await page.locator('.ic-inspector.ic-floating').waitFor()
  await checkRightEdge()
  await capture('canvas-narrow-panel')
  await page.keyboard.press('Escape')
  await page.locator('.ic-inspector-shade').waitFor({ state: 'hidden' })
  const narrow = await view()
  await stage.press('p')
  await checkInkBar(shell)
  await capture('canvas-ink-narrow')
  await page.keyboard.press('Escape')
  assert.equal(await view(), narrow, 'opening the palette must not move the camera')
  await resize(1280, 800)
  await page.waitForFunction(prev => innerWidth >= 1280 &&
    document.querySelector('.ic-shell:not([inert]) .ic-world').style.transform !== prev, narrow)
}

async function checkInkBar(shell) {
  await shell.locator('.ic-inkbar').waitFor()
  const fits = await shell.evaluate(el => {
    const bar = el.querySelector('.ic-inkbar')
    const box = bar.getBoundingClientRect()
    const main = el.querySelector('.ic-toolbar').getBoundingClientRect()
    return box.bottom < main.top && bar.scrollWidth <= bar.clientWidth + 1 &&
      [...bar.querySelectorAll('button')].every(button => {
        const b = button.getBoundingClientRect()
        return b.width >= 22 && b.left >= box.left && b.right <= box.right
      })
  })
  assert(fits, 'the palette should fit above the toolbar with all controls visible')
}

async function exerciseInk({ page, shell, view, draft, capture, address, url, guest, poll }) {
  const start = await view()
  const browser = shell.locator('[data-kind=browser]')
  const lines = browser.locator('.ic-ink polyline')
  const stage = shell.locator('.ic-stage')
  const bar = shell.locator('.ic-inkbar')
  const undo = bar.locator('[data-ink-action=undo]')
  const redo = bar.locator('[data-ink-action=redo]')
  const bounds = await browser.boundingBox()
  const stacking = () => shell.locator('.ic-card').evaluateAll(nodes => nodes.map(node => node.style.zIndex))
  const layers = await stacking()
  const point = (u, v) => [bounds.x + u * bounds.width, bounds.y + v * bounds.height]
  const mark = async (from, to) => {
    await page.mouse.move(...from)
    await page.mouse.down()
    await page.mouse.move(...to, { steps: 6 })
    await page.mouse.up()
  }
  await stage.press('p')
  await checkInkBar(shell)
  assert(await undo.isDisabled() && await redo.isDisabled())
  await bar.locator('[data-brush=rect]').click()
  await page.mouse.click(...point(.35, .35))
  assert.equal(await lines.count(), 0, 'a click is not a rectangle')
  await mark(point(.02, .16), point(.94, .225))
  assert.equal(await lines.first().getAttribute('data-shape'), 'rect')
  await bar.locator('[data-color="#3976ed"]').click()
  await bar.locator('[data-width="6"]').click()
  await page.keyboard.press('a')
  await page.keyboard.down('Shift')
  await mark(point(.75, .43), point(.53, .245))
  await page.keyboard.up('Shift')
  const arrow = lines.last()
  assert.equal(await arrow.getAttribute('data-shape'), 'arrow')
  assert.equal(await arrow.getAttribute('stroke'), '#3976ed')
  assert.equal(await arrow.getAttribute('stroke-width'), '6')
  assert(await arrow.evaluate(el => {
    const a = el.points[0], b = el.points[1]
    return Math.abs(Math.abs(b.x - a.x) - Math.abs(b.y - a.y)) < .01
  }), 'Shift snaps a diagonal arrow')
  assert.equal(await browser.getAttribute('data-selected'), 'true')
  assert.equal(await page.locator('.ic-side .ic-list [aria-current]').getAttribute('title'),
    await browser.locator('.ic-title strong').getAttribute('title'), 'the sidebar marks the drawing surface')
  assert.equal(await page.locator('.ic-map-plane:visible [data-current=true]').getAttribute('data-map-id'),
    await browser.getAttribute('data-window'), 'the map marks the drawing surface')
  assert.deepEqual(await stacking(), layers, 'drawing must not raise a window over its neighbors')
  await capture('canvas-ink')
  await page.keyboard.press('e')
  assert(await bar.locator('[data-width="6"]').isDisabled())
  await page.mouse.move(...point(.75, .43))
  await page.mouse.down()
  await poll(async () => (await lines.count()) === 1, 3000, 'eraser live preview')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await lines.count(), 2, 'Escape cancels the entire erase gesture')
  await mark(point(.75, .43), point(.75, .12))
  assert.equal(await lines.count(), 0, 'drag erases multiple strokes')
  await undo.click()
  assert.equal(await lines.count(), 2, 'one undo restores the entire swipe')
  await redo.click()
  assert.equal(await lines.count(), 0)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(`${mod}+z`)
  assert.equal(await lines.count(), 2)
  await page.keyboard.press(`${mod}+Shift+z`)
  assert.equal(await lines.count(), 0)
  await undo.click()
  await bar.locator('[data-ink-action=done]').click()
  assert.equal(await bar.count(), 0)
  assert.equal(await view(), start)
  const inkGeometry = () => browser.evaluate(card => {
    const content = card.querySelector('webview').getBoundingClientRect()
    const mark = card.querySelector('.ic-ink polyline').getBoundingClientRect()
    const scale = card.getBoundingClientRect().width / card.offsetWidth
    return [content.width, content.height, mark.x - content.x, mark.y - content.y].map(n => n / scale)
  })
  const normal = await inkGeometry()
  await shell.locator('.ic-present').click()
  await browser.locator('.ic-title strong').dblclick()
  await browser.locator('.ic-ink polyline').first().waitFor()
  assert.equal(await browser.getAttribute('data-fixed'), 'true')
  assert((await inkGeometry()).every((n, i) => Math.abs(n - normal[i]) < 1), 'ink stays aligned to the webview in focus')
  await capture('canvas-present-ink')
  await shell.locator('.ic-back').click()
  await shell.locator('.ic-present').click()
  assert.equal(await view(), start)
  await browser.locator('.ic-title button').nth(1).click()
  const ref = await shell.locator('.ic-sheet textarea').inputValue()
  assert.match(ref, /#3976ed: .*→/u, 'reference keeps the arrow direction')
  assert.match(ref, /#ed5a3c: x=/u, 'reference keeps rectangle bounds')
  await capture('canvas-ink-reference')
  await page.keyboard.press('Escape')
  assert.equal(await draft.inputValue(), 'Canvas-only draft')
  const navigate = async target => {
    await address.fill(target)
    await address.press('Enter')
    await poll(() => guest.evaluate((web, expected) => web.getURL() === expected && !web.isLoading(), target),
      10000, 'navigate the existing guest')
  }
  await navigate(`${url}#another-page`)
  assert.equal(await lines.count(), 0)
  await stage.press('p')
  assert(await undo.isDisabled() && await redo.isDisabled(), 'cannot undo hidden-page annotations')
  await page.keyboard.press(`${mod}+z`)
  await page.keyboard.press('Escape')
  await navigate(url)
  assert.equal(await lines.count(), 2, 'returning to the page restores its ink')
}

async function exerciseGestures(page, shell, view) {
  const card = shell.locator('[data-kind=terminal]')
  const title = card.locator('.ic-title strong')
  const drag = async (x, y, dx, dy) => {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 5 })
    await page.mouse.up()
  }
  const start = await card.boundingBox()
  await drag(start.x + 66, start.y + 15, 24, 16)
  const moved = await card.boundingBox()
  assert(Math.abs(moved.x - start.x - 24) < 2 && Math.abs(moved.y - start.y - 16) < 2, 'drag window')
  const handle = await card.locator('.ic-resize').boundingBox()
  await drag(handle.x + 5, handle.y + 5, 46, 36)
  const sized = await card.boundingBox()
  assert(sized.width > moved.width + 40 && sized.height > moved.height + 30, 'resize window')
  const original = await view()
  await title.dblclick()
  await shell.locator('[data-focused=true]').waitFor()
  await page.keyboard.press('Escape')
  await shell.locator('[data-focused=false]').waitFor()
  assert.equal(await view(), original, 'focus must not change the viewport')
  const stage = await shell.locator('.ic-stage').boundingBox()
  await drag(stage.x + 60, stage.y + 70, 28, 22)
  const panned = await view()
  assert.notEqual(panned, original)
  await page.mouse.wheel(0, 88)
  await page.waitForFunction(prev => document.querySelector('.ic-shell:not([inert]) .ic-world').style.transform !== prev, panned)
  await shell.locator('.ic-toolbar button[aria-pressed]').nth(2).click()
  await drag(stage.x + 62, stage.y + 90, 100, 60)
  await shell.locator('.ic-ink polyline').waitFor({ state: 'attached' })
  await page.keyboard.press('Escape')
}

module.exports = { runInfiniteCanvasFlow }

// The tool loop, workbench preload, authenticated bridge and Electron guests
// are real. Only the model is a scripted responder. Never use a live profile.
async function exerciseConnections({ shell, page, application, add, poll, capture, modelFixture, root }) {
  const url = `${modelFixture.baseUrl}/canvas-control`
  const browsers = shell.locator('.ic-card[data-kind=browser]')
  const ordinary = browsers.first()
  const session = shell.locator('.ic-card[data-kind=agent]').first()
  const reply = session.locator('.canvas-agent-log')
  const draft = session.locator('textarea')
  const sheet = shell.locator('.ic-sheet')
  const primary = sheet.locator('.ic-primary')
  const connect = card => card.locator('.ic-title button').nth(1).click()
  const guest = card => card.locator('webview')
  const loaded = async card => poll(async () => {
    if (!(await guest(card).count())) return false
    return guest(card).evaluate(el => { try { return el.getURL() === el.src && !el.isLoading() } catch { return false } })
  }, 12_000, 'original guest ready')
  const guestId = card => guest(card).evaluate(el => el.getWebContentsId())
  const counts = () => browsers.locator('webview').evaluateAll(views => Promise.all(views.map(el => el.executeJavaScript("document.querySelector('output')?.textContent"))))
  await add(0)
  const field = ordinary.locator('input')
  await field.fill(url); await field.press('Enter'); await loaded(ordinary)
  await add(2)
  await session.locator('.canvas-agent-new').click()
  await session.locator('.canvas-agent-bar [data-running=false]').waitFor()
  for (let i = 1; i < 3; i++) {
    await connect(ordinary)
    assert(await sheet.locator('[data-link-mode=operate]').isDisabled())
    await sheet.locator('[data-new-isolated]').click()
    await sheet.locator('[data-isolate]').click()
    await loaded(browsers.nth(i))
  }
  const first = browsers.nth(1), second = browsers.nth(2)
  const ids = await Promise.all([ordinary, first, second].map(guestId))
  assert.equal(new Set(ids).size, 3)
  const partitions = await browsers.locator('webview').evaluateAll(views => views.map(el => el.partition))
  assert.equal(new Set(partitions).size, 3)
  assert(partitions.slice(1).every(p => p.startsWith('temp:kun-canvas-')))
  assert.deepEqual(await counts(), ['Count 0', 'Count 0', 'Count 0'])
  // Foreground tests must run with a real interactive desktop. A distinct
  // offscreen integration test may supply *only* the native focus input on
  // this disposable, loopback-only fixture. Never change app code or defaults.
  const focusFixture = process.argv.includes('--canvas-test-focus')
  if (focusFixture) {
    assert.equal(new URL(url).hostname, '127.0.0.1')
    assert.equal(new URL(url).pathname, '/v1/canvas-control')
    assert.equal(await shell.locator('.ic-card').count(), 4)
    const window = await application.browserWindow(page)
    try {
      await window.evaluate(owner => {
        if (!process.argv.some(s => s.startsWith('--user-data-dir=') && s.includes('kun-ade-desktop-smoke-'))) {
          throw new Error('Focus fixture requires a disposable desktop')
        }
        // Local to this test's throwaway BrowserWindow; never patch a prototype.
        Object.defineProperty(owner, 'isFocused', { value: () => owner.isVisible() && !owner.isMinimized(), configurable: true })
      })
    } finally { await window.dispose() }
  } else {
    await page.bringToFront()
    await poll(() => application.evaluate(({ BrowserWindow, webContents }, id) => {
      const owner = BrowserWindow.fromWebContents(webContents.fromId(id).hostWebContents)
      return owner.isVisible() && owner.isFocused()
    }, ids[1]), 5000, 'unlocked foreground test desktop required')
  }
  await capture('connections-guests')
  const idle = () => session.locator('.canvas-agent-bar [data-running=false]').waitFor({ timeout: 12_000 })
  const verifyReply = async text => {
    await poll(async () => (await reply.innerText()).includes(text), 15_000, text)
    await idle()
  }
  // Draw on the actual managed webview at the current world scale, not on
  // the source page or an unscaled thumbnail. The overlay cannot click it.
  const drawButton = async () => {
    const target = await guest(first).evaluate(async el => {
      const [x, y, w, h, width, height] = await el.executeJavaScript(`(() => {
        const { x, y, width, height } = document.querySelector('#details').getBoundingClientRect()
        return [x, y, width, height, innerWidth, innerHeight]
      })()`)
      const view = el.getBoundingClientRect(), dx = view.width / width, dy = view.height / height
      return [view.x + dx * x - 4, view.y + dy * y - 4, view.x + dx * (x + w) + 4, view.y + dy * (y + h) + 4]
    })
    await shell.locator('.ic-toolbar button[aria-pressed]').nth(2).click()
    await shell.locator('[data-brush=rect]').click()
    await page.mouse.move(target[0], target[1]); await page.mouse.down()
    await page.mouse.move(target[2], target[3], { steps: 5 }); await page.mouse.up()
    await first.locator('.ic-ink [data-shape=rect]').last().waitFor({ state: 'attached' })
    await shell.locator('[data-ink-action=done]').click()
  }
  await drawButton()
  async function request(marker) {
    await idle()
    await connect(first)
    try { await sheet.locator('[data-link-mode=operate]').click({ timeout: 8000 }) }
    catch (cause) {
      const status = await application.evaluate(async ({ BrowserWindow, webContents }, id) => {
        const w = webContents.fromId(id), o = BrowserWindow.fromWebContents(w.hostWebContents)
        return { focused: o.isFocused(), visible: o.isVisible(), loading: w.isLoadingMainFrame(),
          client: await w.executeJavaScript('({visibility:document.visibilityState,width:innerWidth,height:innerHeight})'),
          type: w.getType(), attached: !!w.hostWebContents, main: o.webContents === w.hostWebContents }
      }, ids[1])
      throw new Error(JSON.stringify(status) + ' ' + cause.message)
    }
    await sheet.getByRole('checkbox', { name: /可见控件|Visible controls/u }).check()
    const excerpt = await sheet.locator('textarea').inputValue()
    assert.match(excerpt, /Show more/u)
    if (marker === 'one' || marker === 'resize') assert.match(excerpt, /(?:候选|Candidate): button · Show more/u)
    if (marker === 'duplicate') {
      assert.match(excerpt, /(?:同名按钮|duplicate names)/u)
      assert.match(excerpt, /(?:历史标注|Historical mark)/u)
    }
    assert.doesNotMatch(excerpt, /fixture-private-input|fixture-hidden-neighbour/u)
    await capture(`connections-${marker}-preview`)
    await primary.click()
    await session.locator('.ic-references [data-mode=operate]').waitFor()
    assert.equal(await draft.inputValue(), '')
    const instruction = marker === 'resize' ? 'Use canvas-preview.css to shrink the marked button to 112px. Verify its new width without clicking.'
      : 'Check the selected page, click Show more once and verify.'
    await draft.fill(`[canvas-check-${marker}] ${instruction}`)
    await session.locator('.canvas-agent-submit').click()
    await sheet.locator('.ic-packet').waitFor({ timeout: 8000 })
    assert.equal(await sheet.locator('.ic-packet section').count(), 1)
    assert.match(await sheet.locator('.ic-packet pre').innerText(), /Show more/u)
    await capture(`connections-${marker}-send`)
    await sheet.locator('[data-send-packet]').click()
    await page.locator('.ic-map button[aria-label]').click()
    await second.locator('.ic-title strong').click()
    if (marker === 'resize') {
      const review = session.locator('[data-review-edit]')
      await review.click({ timeout: 12_000 })
      const diff = sheet.locator('.ic-edit-diff')
      assert.equal(await diff.locator('strong').innerText(), 'canvas-preview.css')
      assert.equal(await diff.locator('[data-before]').innerText(), 'width: 156px')
      assert.equal(await diff.locator('[data-after]').innerText(), 'width: 112px')
      await capture('connections-review-edit')
      await page.keyboard.press('Escape')
      await diff.waitFor({ state: 'detached' })
      assert.equal(await readFile(join(root, 'canvas-preview.css'), 'utf8'), '#details { width: 156px; height: 48px; }\n')
      await review.click()
      await sheet.locator('[data-kun-allow]').click()
      await verifyReply('Fixture resize: 156px to 112px').catch(cause => {
        const trace = modelFixture.snapshot().observations.filter(o => o.canvas).map(o => [o.responseTools, o.canvas])
        throw new Error(`${cause.message} ${JSON.stringify(trace)}`)
      })
      const rounds = modelFixture.snapshot().observations.filter(o => o.canvas?.marker === 'resize')
      assert.deepEqual(rounds.flatMap(row => row.responseTools), ['browser_use', 'read', 'edit', 'browser_use'])
      assert.equal(await readFile(join(root, 'canvas-preview.css'), 'utf8'), '#details { width: 112px; height: 48px; }\n')
      assert.equal(await guestId(first), ids[1])
      assert.equal(await guest(first).evaluate(el => el.executeJavaScript("Math.round(document.querySelector('#details').getBoundingClientRect().width)")), 112)
      assert.deepEqual(await counts(), ['Count 0', 'Count 0', 'Count 0'])
      const sent = reply.locator('.ic-sent-excerpts').first()
      assert.equal(await sent.getAttribute('open'), null)
      await sent.locator('summary').click()
      assert.equal(await sent.locator('section div').innerText(), excerpt)
      await sent.locator('summary').click()
      await capture('connections-resized')
      return
    }
    if (marker === 'duplicate') {
      await verifyReply('Fixture duplicate: snapshot')
      assert.equal(await shell.locator('.ic-consent').count(), 0)
      return
    }
    await poll(async () => {
      const consent = shell.locator('.ic-consent')
      if (await consent.isVisible()) return true
      const allow = session.locator('[data-kun-allow]:enabled')
      if (await allow.isVisible()) {
        await allow.click()
        const dialog = application.windows().find(w => w.url().startsWith('data:text/html'))
        if (dialog) {
          await dialog.locator('[data-protected-confirmation]').waitFor({ timeout: 3000 })
          assert.match(await dialog.locator('body').innerText(), /browser_use|Browser Use|浏览器/iu)
          await dialog.locator('#confirm').click()
        }
      }
      return false
    }, 25_000, `action authorization ${marker}`).catch(cause => {
      const observations = modelFixture.snapshot().observations.map(row => row.canvas ?? { browser: row.tools.includes('browser_use') })
      throw new Error(`${cause.message}\n${JSON.stringify(observations)}`)
    })
    await capture(`connections-${marker}-action`)
  }
  await request('resize')
  await drawButton()
  await request('one')
  if (await shell.locator('[data-locate-action]').isVisible()) await shell.locator('[data-locate-action]').click()
  await shell.locator('[data-allow-action]').click({ timeout: 4000 })
  await poll(async () => (await reply.innerText()).includes('Fixture one: Count 1'), 15_000, 'same guest verified by a fresh snapshot')
  assert.deepEqual(await counts(), ['Count 0', 'Count 1', 'Count 0'])
  assert.deepEqual(await Promise.all([ordinary, first, second].map(guestId)), ids)
  await session.locator('.ic-receipt[data-phase=ended]').waitFor()
  await capture('connections-verified')
  const receipt = reply.locator('[data-kind=tool] [data-message-id]').filter({ hasText: /已派发|dispatched/iu }).first()
  assert.match((await reply.locator('[data-kind=tool]').allTextContents()).join(' '), /(?:已派发|dispatched)/iu)
  assert.match((await reply.locator('[data-kind=tool]').allTextContents()).join(' '), /已读取 3 项|Read 3 items/u)
  await reply.locator('.ic-view-receipt').last().click()
  assert.equal(await first.getAttribute('data-selected'), 'true')
  await page.locator('.ic-map button[aria-label]').click()
  await request('two')
  await first.locator('.ic-takeover').click()
  await session.locator('.ic-receipt[data-code=manual_control]').waitFor()
  await poll(async () => (await reply.innerText()).includes('Fixture two: target_expired'), 15_000, 'revoked approval cannot execute')
  assert.deepEqual(await counts(), ['Count 0', 'Count 1', 'Count 0'])
  assert(!modelFixture.snapshot().observations.some(row => row.canvas?.sensitive))
  await capture('connections-revoked')
  await request('replace')
  // Same URL, same label, same rect, new element (also wired to increment).
  await guest(first).evaluate(el => el.executeJavaScript(`(() => {
    const old = document.querySelector('#details'), copy = old.cloneNode(true)
    copy.onclick = old.onclick; old.replaceWith(copy)
  })()`))
  await shell.locator('[data-allow-action]').click({ timeout: 4000 })
  await verifyReply('Fixture replace: target_changed')
  assert.deepEqual(await counts(), ['Count 0', 'Count 1', 'Count 0'])
  await request('reload')
  await guest(first).evaluate(el => el.reload())
  await verifyReply('Fixture reload: target_expired')
  await loaded(first)
  assert.equal(await shell.locator('.ic-consent').count(), 0)
  assert.equal(await guestId(first), ids[1])
  await guest(first).evaluate(el => el.executeJavaScript(`(() => {
    const old = document.querySelector('#details'), copy = old.cloneNode(true)
    copy.id = 'duplicate'; copy.onclick = old.onclick; old.after(copy)
  })()`))
  await request('duplicate')
  assert.deepEqual(await counts(), ['Count 0', 'Count 0', 'Count 0'])
  assert(!modelFixture.snapshot().observations.some(row => row.canvas?.sensitive))
  await capture('connections-duplicates')

  // The two writes bracket final confirmation, on a disposable smoke file.
  const name = 'revision-check.txt', path = join(root, name)
  await writeFile(path, 'obsolete\n', { flag: 'wx' })
  await add(3)
  const file = shell.locator('[data-kind=file]')
  await file.locator(`.ic-file-body button[title="${name}"]`).click()
  await file.locator('pre').evaluate(el => {
    const r = document.createRange()
    r.setStart(el.firstChild, 0); r.setEnd(el.firstChild, 8)
    document.getSelection().removeAllRanges(); document.getSelection().addRange(r)
  })
  await connect(file)
  await sheet.locator('[data-link-mode=follow]').click()
  assert.match(await sheet.locator('textarea').inputValue(), /L1.*\n.*\nobsolete/u)
  await primary.click()
  await session.locator('.ic-references [data-mode=follow]').waitFor()
  await writeFile(path, 'replaced\n')
  await draft.fill('[canvas-file-review] Check the selected line.')
  await session.locator('.canvas-agent-submit').click()
  await sheet.locator('.ic-changes summary').click()
  assert.match(await sheet.locator('.ic-changes pre').innerText(), /obsolete/u)
  assert.match(await sheet.locator('.ic-packet pre').innerText(), /replaced/u)
  await capture('connections-changed-file')
  const requests = modelFixture.snapshot().observations.length
  await writeFile(path, 'approved\n')
  await sheet.locator('[data-send-packet]').click()
  await sheet.locator('[role=alert]').waitFor({ timeout: 5000 })
  assert.equal(modelFixture.snapshot().observations.length, requests)
  assert(await sheet.evaluate(el => el.contains(document.activeElement)))
  await sheet.locator('[data-recheck]').click()
  assert.match(await sheet.locator('.ic-packet pre').innerText(), /approved/u)
  assert.equal(modelFixture.snapshot().observations.length, requests)
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'detached', timeout: 2500 })
  assert.match(await draft.inputValue(), /canvas-file-review/u)
  await session.locator('.canvas-agent-submit').click()
  assert.match(await sheet.locator('.ic-packet pre').innerText(), /approved/u)
  await sheet.locator('[data-send-packet]').click()
  await verifyReply('Fixture received approved revision')
  assert.equal(await session.locator('.ic-references [data-mode=follow]').count(), 1)
  assert.equal(await draft.inputValue(), '')
  await capture('connections-file-receipt')
  await session.locator('.ic-references [data-mode=follow] button').last().click()

  // Copy only one visible tool receipt from one conversation to another.
  await add(2)
  const other = shell.locator('.ic-card[data-kind=agent]').nth(1)
  await other.locator('.canvas-agent-new').click()
  await other.locator('.canvas-agent-bar [data-running=false]').waitFor()
  await page.locator('.ic-map button[aria-label]').click()
  await draft.fill('never-forward-my-draft')
  await receipt.scrollIntoViewIfNeeded()
  await receipt.evaluate(el => {
    const range = document.createRange(); range.selectNodeContents(el)
    document.getSelection().removeAllRanges(); document.getSelection().addRange(range)
  })
  await connect(session)
  await sheet.locator('[data-link-mode=follow]').click({ timeout: 4000 })
  const shared = await sheet.locator('textarea').inputValue()
  assert.match(shared, /已派发|dispatched/iu)
  assert.doesNotMatch(shared, /never-forward|canvas-check|Fixture|see-one|tabId|sessionId|approved|Count 1|定位|Locate/u)
  await capture('connections-share-receipt')
  await primary.click()
  // New threads also make a tool-less title request. Count only actual Agent rounds.
  const agentRounds = () => modelFixture.snapshot().observations.filter(row => row.tools.length > 0).length
  const before = agentRounds()
  await other.locator('textarea').fill('[canvas-receipt-review] Read just this result.')
  await other.locator('.canvas-agent-submit').click()
  assert.equal(await sheet.locator('.ic-packet pre').innerText(), shared)
  assert.equal(agentRounds(), before)
  await sheet.locator('[data-send-packet]').click()
  await poll(async () => (await other.locator('.canvas-agent-log').innerText()).includes('Fixture received only the selected receipt'),
    15_000, 'only the selected receipt was sent')
  await other.locator('.canvas-agent-bar [data-running=false]').waitFor()
  assert.equal(agentRounds(), before + 1)
  assert.equal(await other.locator('.canvas-agent-message[data-kind=user]').count(), 1)
  assert.equal(await draft.inputValue(), 'never-forward-my-draft')
  await other.locator('.ic-references [data-mode=follow] button').last().click()

  // Exercise a real PTY and a real xterm selection. Only the disposable smoke
  // driver types here. No command or PTY handle is attached to the conversation.
  await add(1)
  const terminalCard = shell.locator('.ic-card[data-kind=terminal]')
  const terminal = terminalCard.locator('.canvas-terminal')
  const rows = terminal.locator('.xterm-rows')
  const typeCommand = async value => {
    await terminal.locator('.xterm-helper-textarea').focus()
    await page.keyboard.type(value); await page.keyboard.press('Enter')
  }
  await poll(async () => (await rows.innerText()).trim().length > 0, 20_000, 'new interactive terminal')
  await typeCommand(process.platform === 'win32' ? "echo ('PICKED' + 'LOG')" : "printf 'PICKED%s\\n' LOG")
  await poll(async () => (await rows.innerText()).includes('PICKEDLOG'), 10_000, 'terminal selection fixture')
  const logLine = rows.locator(':scope > div').filter({ hasText: 'PICKEDLOG' }).last()
  const box = await logLine.boundingBox()
  await page.mouse.dblclick(box.x + 10, box.y + box.height / 2)
  await connect(terminalCard)
  const destination = await other.getAttribute('data-window')
  assert.equal(await sheet.locator('select').inputValue(), '')
  await sheet.locator('select').selectOption(destination)
  await sheet.locator('[data-link-mode=follow]').click({ timeout: 4000 })
  assert.match(await sheet.locator('textarea').inputValue(), /PICKEDLOG/u)
  assert.doesNotMatch(await sheet.locator('textarea').inputValue(), /printf|echo |PICKED%s/u)
  await primary.click()
  await page.locator('.ic-map button[aria-label]').click()
  await typeCommand('exit')
  await terminal.locator('.canvas-terminal-status button').click({ timeout: 7000 })
  await poll(async () => (await rows.innerText()).trim().length > 0 && !(await rows.innerText()).includes('PICKEDLOG'),
    15_000, 'restarted terminal in same card')
  await other.locator('textarea').fill('Do not follow a replacement terminal')
  await other.locator('.canvas-agent-submit').click()
  await sheet.locator('[role=alert]').waitFor({ timeout: 4000 })
  assert.equal(await sheet.locator('[data-send-packet]').count(), 0)
  assert.equal(agentRounds(), before + 1)
  await capture('connections-restarted-terminal')
  return [focusFixture ? 'Integration fixture: native focus simulated' : 'Native workbench foreground verified',
    'Kun read and edited CSS, then measured the marked button from 156px to 112px in the same guest without clicking',
    'Only the selected of three same-URL guest counters changed', 'Browser Use re-observed the counter after live authorization',
    'Takeover and reload revoked pending actions', 'No private or hidden DOM data in the offline model',
    'A drawn rectangle suggested the current control, then became historical',
    'Replacement and duplicate controls cannot use prior approval',
    'Live file changed during review: refused stale send, delivered only approved lines, kept link',
    'One selected browser receipt reached the other conversation once; no adjacent messages, auto-send or draft',
    'Only the selected PTY word was attached; restarting the same card invalidated the connection']
}
