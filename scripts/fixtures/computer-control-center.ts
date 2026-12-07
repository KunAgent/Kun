import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'

/** Exercise local settings in the actual viewer, then switch between two approved synthetic displays. */
export async function exerciseControlCenter(window: BrowserWindow) {
  await window.webContents.executeJavaScript(`(async () => {
    const deadline = performance.now() + 12000
    while (document.querySelector('#control').disabled || document.querySelector('#stream-stats').hidden) {
      if (performance.now() > deadline) throw Error('No healthy viewer for control center')
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  })()`)
  if (!window.isVisible() && process.env.KUN_FIXTURE_VIEWER_IMAGES) {
    await window.webContents.executeJavaScript("document.querySelector('#settings-toggle').click()")
    await new Promise(resolve => setTimeout(resolve, 150))
    await writeFile(join(process.env.KUN_FIXTURE_VIEWER_IMAGES, 'control-center.png'), (await window.webContents.capturePage()).toPNG())
    await window.webContents.executeJavaScript("document.querySelector('#settings-toggle').click()")
  }
  const result = await window.webContents.executeJavaScript(`(async () => {
    const el = id => document.getElementById(id)
    const page = name => document.querySelector('[data-open="' + name + '"]').click()
    const check = (value, message) => { if (!value) throw Error(message) }
    const until = async check => {
      const deadline = performance.now() + 12000
      while (!check()) {
        if (performance.now() > deadline) throw Error('display change failed: ' + el('mode').textContent + ' ' + el('overlay-detail').textContent)
        await new Promise(resolve => setTimeout(resolve, 40))
      }
    }
    el('settings-toggle').click()
    for (const name of ['screens', 'quality', 'window', 'audio', 'security', 'devices', 'tools', 'more']) {
      page(name)
      check(!document.querySelector('[data-page="' + name + '"]').hidden, 'missing ' + name)
      el('menu-back').click()
    }
    page('devices')
    el('reverse-wheel').click()
    el('wheel-speed').value = '150'
    el('wheel-speed').dispatchEvent(new Event('input'))
    check(el('speed-label').textContent === '150%', 'wheel speed')
    el('menu-back').click()
    page('audio')
    el('volume').value = '35'
    el('volume').dispatchEvent(new Event('input'))
    check(el('video').volume === .35, 'local volume')
    el('mute').click()
    check(el('video').muted, 'local mute')
    el('mute').click()
    el('menu-back').click()
    page('tools'); page('stats')
    document.dispatchEvent(new KeyboardEvent('keydown', {code:'Escape', bubbles:true}))
    check(!document.querySelector('[data-page="tools"]').hidden, 'escape should go up one level')
    el('menu-back').click()
    const display = el('display')
    check(display.length === 2 && !el('next-display').disabled, 'both approved displays')
    const first = el('video').srcObject
    const mac = navigator.platform.startsWith('Mac')
    document.dispatchEvent(new KeyboardEvent('keydown', {code:'KeyN', altKey:true, metaKey:mac, ctrlKey:!mac, bubbles:true}))
    await until(() => display.selectedIndex === 1 && first !== el('video').srcObject && !el('control').disabled)
    check(el('mode').textContent === '仅查看', 'new display must be view only')
    el('settings-toggle').click(); page('screens')
    el('screen-list').querySelector('button').click()
    await until(() => display.selectedIndex === 0 && !el('control').disabled)
    return el('mode').textContent
  })()`)
  assert.equal(result, '仅查看')
}
