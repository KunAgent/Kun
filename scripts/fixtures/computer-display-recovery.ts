import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'

/** The synthetic host stops sharing the original monitor. A refresh alone must never show its replacement. */
export async function exerciseDisplayRecovery(window: BrowserWindow, change: () => Promise<void>, idle: () => Promise<boolean>) {
  const js = (code: string) => window.webContents.executeJavaScript(code)
  const wait = async (condition: string) => {
    const deadline = Date.now() + 12000
    while (!await js(condition)) {
      if (Date.now() > deadline) throw Error('Display recovery timed out at ' + condition)
      await new Promise(resolve => setTimeout(resolve, 40))
    }
  }
  const capture = async (name: string) => {
    const directory = process.env.KUN_FIXTURE_VIEWER_IMAGES
    if (!directory) return
    await new Promise(resolve => setTimeout(resolve, 120))
    await writeFile(join(directory, name + '.png'), (await window.webContents.capturePage()).toPNG())
  }
  await wait("!document.querySelector('#control').disabled && document.querySelector('#video').videoWidth > 0")
  assert.equal(await js("!!document.querySelector('#display-choices')"), true)
  await change()
  await wait("document.body.dataset.login === 'true' && !document.querySelector('#retry').disabled")
  assert.equal(await js("document.querySelector('#login-recovery').open"), false)
  assert.equal(await js("document.querySelector('#video').srcObject"), null)
  await capture('inactive')
  for (let attempt = 0; attempt < 2; attempt++) {
    await js("document.querySelector('#retry').click()")
    await wait("!document.querySelector('#display-choices').hidden && !document.querySelector('#retry').hidden")
    assert.equal(await idle(), true)
    assert.equal(await js("document.querySelector('#display').selectedIndex"), -1)
    assert.equal(await js("document.querySelector('#display-prompt').hidden"), false)
    assert.equal(await js("document.querySelectorAll('#display-choices button').length"), 1)
  }
  await capture('choose-display')
  await js("document.querySelector('#display-choices button').click()")
  await wait("!document.querySelector('#control').disabled && document.querySelector('#video').videoWidth > 0")
  assert.equal(await js("document.querySelector('#mode').textContent"), '仅查看')
  assert.match(await js("document.querySelector('#display').selectedOptions[0].text"), /Second display/)
}
