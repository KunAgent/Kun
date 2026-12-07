import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { validateDesktopParams, validateDesktopResult, type DesktopParams } from '@kun/remote-protocol'
import { macUnlock, type UnlockOperation } from '../../src/main/computer-access/mac-unlock'
import { requestMacRecovery } from '../../src/main/computer-access/unlock-dialog'
import { DesktopUnlockCoordinator } from '../../src/main/remote-desktop/desktop-unlock'
import { COMPUTER_VIEWER_CHANNELS as channels } from '../../src/shared/computer-viewer-channels'

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function wait(label: string, check: () => boolean | Promise<boolean>) {
  const until = Date.now() + 10000
  while (!await check()) {
    if (Date.now() > until) throw Error('Timeout waiting for ' + label)
    await delay(50)
  }
}

// Only sends synthetic input to this fixture's Electron windows. Never calls the OS unlock helper.
export function createLockedMac() {
  const sample = randomUUID()
  let locked = true, attempts = 0, boxes = 0
  const lockState = async () => ({ lockState: locked ? 'locked' as const : 'unlocked' as const, inputReady: true })
  const unlock = new DesktopUnlockCoordinator({
    supported: () => true, readLockState: lockState,
    runUnlock: async value => {
      attempts++
      if (value !== sample) throw Error('DESKTOP_UNLOCK_DENIED')
      locked = false
    }
  })
  return {
    dependencies: { unlockSupported: () => true, lockState, unlock },
    bind(window: BrowserWindow, invoke: (method: UnlockOperation, params: unknown) => Promise<unknown>) {
      const recovery = macUnlock('测试 Mac', 'fixture-host', async <M extends UnlockOperation>(method: M, params: DesktopParams[M]) => {
        validateDesktopParams(method, params)
        if (method === 'desktop.unlock.submit') {
          assert.ok(!JSON.stringify(params).includes(sample))
          boxes++
        }
        return validateDesktopResult(method, await invoke(method, params))
      })
      for (const [channel, submit] of [[channels.lockStatus, false], [channels.unlock, true]] as const) {
        ipcMain.handle(channel, event => {
          assert.equal(event.sender, window.webContents)
          return requestMacRecovery(window, submit, () => !window.isDestroyed() && (!submit || window.isFocused()), async () => recovery)
        })
      }
    },
    async exercise(window: BrowserWindow, stopForLock: () => Promise<void>) {
      if (process.platform === 'darwin') app.focus({ steal: true })
      window.focus()
      const evaluate = (code: string) => window.webContents.executeJavaScript(code)
      const button = "document.querySelector('#mac-unlock button')"
      const show = async () => {
        await wait('focused recovery action', async () => window.isFocused() && await evaluate(
          `!!${button}?.offsetWidth && !${button}.disabled`))
        const images = process.env.KUN_FIXTURE_VIEWER_IMAGES
        if (images && attempts === 0) {
          const rect = await evaluate(`(() => {
            const r = document.querySelector('.connection-card').getBoundingClientRect()
            return { x:Math.floor(r.x)-18, y:Math.floor(r.y)-18, width:Math.ceil(r.width)+36, height:Math.ceil(r.height)+36 }
          })()`)
          await writeFile(join(images, 'mac-locked.png'), (await window.webContents.capturePage(rect)).toPNG())
        }
        const point = await evaluate(`(() => {const r=${button}.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`)
        for (const type of ['mouseDown', 'mouseUp'] as const)
          window.webContents.sendInputEvent({ type, button: 'left', clickCount: 1, ...point })
        const find = () => BrowserWindow.getAllWindows().find(w => w.getParentWindow() === window)
        await wait('protected prompt', async () => {
          const child = find()
          return !!child?.isFocused() && await child.webContents.executeJavaScript("document.activeElement?.id === 'password'")
        })
        if (images && attempts === 0) {
          const child = find()!
          assert.equal(await child.webContents.executeJavaScript("document.getElementById('password').value"), '')
          await writeFile(join(images, 'mac-unlock-dialog.png'), (await child.webContents.capturePage()).toPNG())
        }
        return find()!
      }
      const answer = async (value?: string) => {
        const child = await show()
        assert.equal(await evaluate("document.querySelector('input[type=password]') === null"), true)
        assert.equal(await child.webContents.executeJavaScript("document.querySelector('#password').value === '' && !window.kunComputerViewer"), true)
        if (value) await child.webContents.insertText(value)
        child.webContents.sendInputEvent({ type: 'keyDown', keyCode: value ? 'Enter' : 'Escape' })
        await wait('prompt close', () => child.isDestroyed())
      }
      await answer()
      assert.equal(attempts, 0)
      await answer('incorrect synthetic value')
      await wait('password rejection', () => evaluate("document.querySelector('#mac-unlock').textContent.includes('未接受')"))
      assert.equal(attempts, 1)
      assert.ok(locked)
      await answer(sample)
      const viewing = () => wait('fresh view-only media', () => evaluate(`
        document.getElementById('mode').textContent === '仅查看' &&
        document.getElementById('video').videoWidth > 0 &&
        !document.getElementById('control').disabled &&
        document.getElementById('control').getAttribute('aria-pressed') === 'false' &&
        document.getElementById('mac-unlock').hidden`))
      await viewing()
      await evaluate("document.getElementById('control').click()")
      await wait('explicit control', () => evaluate("document.getElementById('control').getAttribute('aria-pressed') === 'true'"))
      locked = true
      await stopForLock()
      await wait('old screen cleared', () => evaluate("!document.getElementById('video').srcObject"))
      await answer(sample)
      await viewing()
      assert.equal(boxes, 3)
      assert.equal(attempts, 3)
      return { simulatedMacLock: true, cancelled: true, rejectedOnce: true, encryptedSubmissions: boxes, relocked: true, resumedViewOnly: true }
    }
  }
}
