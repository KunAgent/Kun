const assert = require('node:assert/strict')
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { buildSync } = require('esbuild')

// Real Electron permission dispatch, using only this fixture's own web contents.
// It never selects a desktop screen, opens camera/microphone, or loads user data.
const temporary = mkdtempSync(join(tmpdir(), 'kun-capture-permissions-'))
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
app.setPath('userData', join(temporary, 'profile'))
app.on('window-all-closed', () => {})
writeFileSync(join(temporary, 'capture.html'), '<!doctype html><title>Kun capture permission fixture</title><body style="background:blue">Synthetic capture fixture</body>')
buildSync({ entryPoints: [join(__dirname, '../src/main/remote-desktop/capture-permissions.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: join(temporary, 'policy.cjs') })
const { permitsDesktopCapture } = require(join(temporary, 'policy.cjs'))

async function scenario(mode, camera = false, microphone = false, displayAudio = false) {
  const window = new BrowserWindow({ show: false, width: 320, height: 200,
    webPreferences: { partition: `capture-permission-${mode}-${camera}-${microphone}-${displayAudio}`, sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false } })
  const requests = [], checks = []
  let selectedOwnFrame = false
  const session = window.webContents.session
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    requests.push({ permission, mediaTypes: details.mediaTypes })
    callback(contents === window.webContents && (mode === 'media-only'
      ? permission === 'media' : permitsDesktopCapture(permission, details, 'request', mode === 'game')))
  })
  session.setPermissionCheckHandler((contents, permission, _origin, details) => {
    checks.push({ permission, mediaType: details.mediaType })
    return contents === window.webContents && (mode === 'media-only'
      ? permission === 'media' : permitsDesktopCapture(permission, details, 'check', mode === 'game'))
  })
  session.setDisplayMediaRequestHandler((request, callback) => {
    if (request.frame !== window.webContents.mainFrame || request.audioRequested || !request.videoRequested) return callback({})
    selectedOwnFrame = true
    callback({ video: request.frame })
  })
  try {
    await window.loadFile(join(temporary, 'capture.html'))
    const result = await window.webContents.executeJavaScript(`(async () => {
      try {
        const stream = await navigator.mediaDevices.${camera || microphone ? 'getUserMedia' : 'getDisplayMedia'}({video:${!microphone},audio:${microphone || displayAudio}});
        const track=stream.getTracks()[0]; const live=track.readyState==='live';
        for(const t of stream.getTracks())t.stop();
        return {live,ended:track.readyState==='ended'};
      } catch(error) {return {error:error.name};}
    })()`)
    return { mode, camera, microphone, displayAudio, requests, checks, selectedOwnFrame, ...result }
  } finally { window.destroy() }
}

const timeout = setTimeout(() => { console.error('Capture permission smoke timed out'); app.exit(1) }, 20000)
app.whenReady().then(async () => {
  try {
    const mediaOnly = await scenario('media-only')
    assert.equal(mediaOnly.error, 'NotAllowedError')
    assert.equal(mediaOnly.selectedOwnFrame, false)
    assert.ok(mediaOnly.requests.some(request => request.permission === 'display-capture'))
    const fixed = await scenario('fixed')
    assert.equal(fixed.live, true, JSON.stringify(fixed))
    assert.equal(fixed.ended, true)
    assert.equal(fixed.selectedOwnFrame, true)
    assert.ok(fixed.requests.some(request => request.permission === 'display-capture'))
    const displayAudioDenied = await scenario('fixed', false, false, true)
    assert.equal(displayAudioDenied.error, 'NotAllowedError')
    assert.equal(displayAudioDenied.selectedOwnFrame, false)
    assert.ok(displayAudioDenied.requests.some(request => request.permission === 'display-capture' && request.mediaTypes?.includes('audio')))
    const camera = await scenario('fixed', true)
    assert.equal(camera.error, 'NotAllowedError')
    assert.equal(camera.selectedOwnFrame, false)
    const microphone = await scenario('game', false, true)
    assert.equal(microphone.error, 'NotAllowedError')
    assert.equal(microphone.selectedOwnFrame, false)
    assert.ok(microphone.requests.some(request => request.mediaTypes?.includes('audio')))
    const evidence = { electron: process.versions.electron, mediaOnly, fixed, displayAudioDenied, camera, microphone }
    if (process.env.KUN_CAPTURE_PERMISSION_EVIDENCE) writeFileSync(process.env.KUN_CAPTURE_PERMISSION_EVIDENCE, JSON.stringify(evidence, null, 2))
    console.log(JSON.stringify(evidence))
    clearTimeout(timeout); rmSync(temporary, { recursive: true, force: true }); app.exit(0)
  } catch (error) { clearTimeout(timeout); console.error(error.message); app.exit(1) }
})
