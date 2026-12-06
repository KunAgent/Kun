import type { BrowserWindow } from 'electron'

export async function exerciseAudioRecovery(window: BrowserWindow, loseAudio: () => void) {
  const evaluate = (code: string) => window.webContents.executeJavaScript(code)
  const wait = async (label: string, condition: string) => {
    const deadline = Date.now() + 12000
    while (!await evaluate(condition)) {
      if (Date.now() > deadline) throw Error(label + ' ' + await evaluate("document.getElementById('mode').textContent + ' ' + document.getElementById('error-message').textContent"))
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  await evaluate(`(() => {
    const el = id => document.getElementById(id)
    window.controls = {
      video: el('video'), quality: el('quality'), input: el('control'), retry: el('retry-audio'),
      sound: () => el('audio-toggle').getAttribute('aria-pressed') === 'true' &&
        el('video').srcObject?.getAudioTracks().some(track => !track.muted && track.readyState === 'live'),
      controlling: () => el('control').getAttribute('aria-pressed') === 'true'
    }
  })()`)
  await wait('office video', '!controls.input.disabled')
  await evaluate("controls.quality.value = 'game60'; controls.quality.dispatchEvent(new Event('change'))")
  await wait('silent game video after audio startup failure', '!controls.input.disabled && !controls.retry.hidden && !controls.sound()')
  await evaluate('window.initialVideo = controls.video.srcObject.getVideoTracks()[0]; controls.input.click()')
  await wait('control with silent video', 'controls.controlling()')
  await evaluate('controls.retry.click()')
  await wait('first audio recovery', 'controls.sound() && controls.controlling()')
  loseAudio()
  await wait('independent audio loss', '!controls.sound() && !controls.retry.hidden && controls.controlling()')
  await evaluate('controls.retry.click()')
  await wait('second audio recovery', 'controls.sound() && controls.controlling() && initialVideo === controls.video.srcObject.getVideoTracks()[0]')
  return { audioStartupFallback: true, audioExitRecovered: true, sameVideoTrack: true, retainedControl: true }
}
