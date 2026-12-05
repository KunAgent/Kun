import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, type BrowserWindow } from 'electron'

export async function exerciseViewerSession(window: BrowserWindow, fullscreen: boolean, interrupt?: () => Promise<void>, pauseHeartbeats?: () => void) {
  const js = (source: string) => window.webContents.executeJavaScript(source)
  const click = async (id: string) => {
    // Keep real user activation for the system handoff and video surface. Menu actions also
    // support keyboard activation and must work without a pointer at the center of the row.
    if (['settings-toggle', 'login-toggle', 'fullscreen', 'retry'].includes(id)) {
      await wait(`document.getElementById(${JSON.stringify(id)}).getClientRects().length > 0`, 'visible ' + id)
      await js(`document.getElementById(${JSON.stringify(id)}).click()`)
      return
    }
    window.show()
    if (process.platform === 'darwin') app.focus({ steal: true })
    window.focus()
    await wait('document.hasFocus()', 'viewer focus before ' + id)
    await wait(`document.getElementById(${JSON.stringify(id)}).getClientRects().length > 0`, 'visible ' + id)
    const point = await js(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    window.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point})
    window.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point})
  }
  const wait = async (condition: string, step = condition) => {
    const deadline = Date.now() + 15000
    while (!await js(condition)) {
      if (Date.now() >= deadline) {
        const state = { fullscreen: window.isFullScreen(), visible: window.isVisible(), focused: window.isFocused(), bounds: window.getBounds(),
          label: await js("document.querySelector('#mode').textContent"), detail: await js("document.querySelector('#overlay-detail').textContent") }
        throw Error(step + ' timed out: ' + JSON.stringify(state))
      }
      await new Promise(resolve => setTimeout(resolve, 40))
    }
  }
  await wait("!document.querySelector('#retry').hidden")
  assert.match(await js("document.querySelector('#overlay-detail').textContent"), /连接/)
  const integrated = await js("Boolean(document.body.dataset.frame)")
  const inspect = async (name: string) => {
    if (!integrated) return
    const bounds = await js(`(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect()
      return { height: rect('#tools').height, stage: rect('#stage').top, host: rect('.host').left,
        fits: rect('nav').right <= innerWidth && rect('.screen-tab').right <= rect('nav').left,
        interactive: getComputedStyle(document.querySelector('#settings-toggle')).appRegion,
        drag: getComputedStyle(document.querySelector('#tools')).appRegion }
    })()`)
    assert.equal(bounds.height, 40)
    assert.equal(bounds.stage, 40)
    if (process.platform === 'darwin') assert.ok(bounds.host >= 90)
    assert.ok(bounds.fits)
    assert.equal(bounds.drag, 'drag')
    assert.equal(bounds.interactive, 'no-drag')
    if (name === 'compact') assert.ok(await js("document.querySelector('#overlay').scrollHeight <= document.querySelector('#overlay').clientHeight"))
    await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
    const directory = process.env.KUN_FIXTURE_VIEWER_IMAGES
    if (!directory) return
    window.show()
    if (process.platform === 'darwin') app.focus({ steal: true })
    window.focus()
    await wait('document.hasFocus()', 'focus for the window preview')
    await new Promise(resolve => setTimeout(resolve, 350))
    const file = join(directory, name + '.png')
    if (process.platform === 'darwin' && process.env.KUN_FIXTURE_NATIVE_FRAME === '1') {
      // Only the synthetic viewer window, including the native window controls.
      const id = /^window:([1-9][0-9]*):/.exec(window.getMediaSourceId())?.[1]
      assert.ok(id)
      await promisify(execFile)('/usr/sbin/screencapture', ['-x', '-o', '-l', id, file])
    } else await writeFile(file, (await window.webContents.capturePage()).toPNG())
  }
  if (pauseHeartbeats) {
    if (integrated) {
      await wait("!document.querySelector('#login-recovery').hidden && !document.querySelector('#return-option').hidden")
      await inspect('locked')
      window.setSize(640, 460)
      await wait('innerWidth === 640')
      await inspect('compact')
      window.setSize(1180, 780)
      await wait('innerWidth === 1180')
    } else {
      assert.equal(await js("document.querySelector('#overlay-title').textContent"), '等待远端桌面')
      await click('login-recovery')
      await wait("!document.querySelector('#login-panel').hidden")
    }
    if (await js("Boolean(document.querySelector('#external-login'))")) {
      assert.equal(await js("document.querySelector('#login-recovery').open"), false)
      await click('external-login')
      await wait("document.querySelector('#login-recovery').open")
    }
    if (!integrated) await js("document.querySelector('#login-address').value = 'office-pc.local:3389'")
    await click('login-open')
    await wait("document.querySelector('#login-panel').hidden", 'system login from the lock screen')
  }
  if (!integrated || !pauseHeartbeats) await js("document.querySelector('#retry').click()")
  await wait("!document.querySelector('#control').disabled && document.querySelector('#video').videoWidth > 0")
  assert.equal(await js("document.querySelector('#mode').textContent"), '仅查看')
  if (integrated) {
    await click('settings-toggle')
    await wait("!document.querySelector('#menu-home').hidden && !document.querySelector('#stream-stats').hidden")
    await inspect('control-center')
    await click('settings-toggle')
  }
  await js("window.fixtureStream = document.querySelector('#video').srcObject")
  if (pauseHeartbeats) {
    pauseHeartbeats()
    await wait("!document.querySelector('#retry').hidden && !document.querySelector('#retry').disabled", 'fresh foreground lease')
    await click('retry')
    await wait("!document.querySelector('#control').disabled && document.querySelector('#video').srcObject !== window.fixtureStream", 'manual retry after lease expiry')
    await js("window.fixtureStream = document.querySelector('#video').srcObject")
  }
  if (interrupt) {
    await interrupt()
    await wait("!document.querySelector('#relay-retry').hidden")
    await js("document.querySelector('#relay-retry').click()")
    await wait("document.querySelector('#mode').textContent === '仅查看' && document.querySelector('#stream-stats').textContent.includes('TURN 中继')")
    assert.equal(await js("document.querySelector('#video').srcObject !== window.fixtureStream && document.querySelector('#video').videoWidth > 0"), true)
    await js("window.fixtureStream = document.querySelector('#video').srcObject")
    await wait("!document.querySelector('#control').disabled")
  }
  if (!fullscreen) return
  const hasSystemLogin = await js("Boolean(document.querySelector('#login-toggle'))")
  if (hasSystemLogin) {
    await wait("!document.querySelector('#elapsed').hidden && document.querySelector('#display').selectedOptions.length === 1")
    await click('settings-toggle')
    if (integrated) await js("document.querySelector('[data-open=security]').click()")
    await click('login-toggle')
    await wait("!document.querySelector('#login-panel').hidden")
    await js("document.querySelector('#login-address').value = 'office-pc.local:3389'")
    await click('login-open')
    await wait("document.querySelector('#login-panel').hidden", 'system login handoff')
  }
  await click(hasSystemLogin ? 'video' : 'control')
  await wait("document.querySelector('#control').getAttribute('aria-pressed') === 'true'")
  await click('control')
  await wait("document.querySelector('#control').getAttribute('aria-pressed') === 'false'")
  if (integrated) await click('settings-toggle')
  await click('fullscreen')
  await wait("document.body.classList.contains('fullscreen') && !document.querySelector('#fullscreen').disabled", 'toolbar fullscreen')
  assert.equal(window.isFullScreen(), true, 'Electron entered native fullscreen')
  const fillsWindow = await js("(()=>{const r=document.querySelector('#stage').getBoundingClientRect();return r.x===0 && r.y===0 && r.width===innerWidth && r.height===innerHeight})()")
  assert.equal(fillsWindow, true, 'the stage fills the fullscreen window')
  await wait("document.querySelector('#tools').inert && !document.querySelector('#reveal').hidden")
  await js("document.querySelector('#reveal').click();document.querySelector('#settings-toggle').click()")
  await wait("!document.querySelector('#settings-panel').hidden")
  if (integrated) await js("document.querySelector('[data-open=window]').click()")
  await js("const scale=document.querySelector('#scale');scale.value='actual';scale.dispatchEvent(new Event('change'))")
  assert.equal(await js("Math.abs(document.querySelector('#video').clientWidth * devicePixelRatio - document.querySelector('#video').videoWidth) <= devicePixelRatio"), true, 'the video uses its native pixel width')
  await js("scale.value='fit';scale.dispatchEvent(new Event('change'));document.querySelector('#collapse').click()")
  window.setFullScreen(false) // Simulate exit via the OS window controls.
  await wait("!document.body.classList.contains('fullscreen') && !document.querySelector('#tools').inert")
  assert.equal(await js("document.querySelector('#fullscreen').getAttribute('aria-pressed')"), 'false', 'the toolbar follows native fullscreen exit')
  await js("document.dispatchEvent(new KeyboardEvent('keydown',{code:'F11',bubbles:true}))")
  await wait("document.body.classList.contains('fullscreen') && !document.querySelector('#fullscreen').disabled", 'F11 after native exit')
  await js("document.dispatchEvent(new KeyboardEvent('keydown',{code:'Escape',bubbles:true}))")
  await wait("!document.body.classList.contains('fullscreen') && !document.querySelector('#fullscreen').disabled")
  assert.equal(window.isFullScreen(), false)
  assert.equal(await js("document.querySelector('#video').srcObject === window.fixtureStream && document.querySelector('#mode').textContent === '仅查看'"), true, 'fullscreen changes preserve the active view-only stream')
}
