import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'

/** Vary the viewer's quality feedback while real WebRTC video, input leases and encoder changes run. */
export async function exerciseViewerQuality(viewer: BrowserWindow, capture: () => BrowserWindow | undefined) {
  await viewer.webContents.executeJavaScript(`(async () => {
    const deadline = performance.now() + 15000
    while (document.getElementById('control').disabled || !document.getElementById('video').videoWidth) {
      if (performance.now() >= deadline) throw Error('Viewer did not receive a controllable stream')
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  })()`)
  const host = capture()
  assert.ok(host)
  await host.webContents.executeJavaScript(`(() => {
    window.appliedEncodings = []
    const apply = RTCRtpSender.prototype.setParameters
    RTCRtpSender.prototype.setParameters = async function(parameters) {
      await apply.call(this, parameters)
      const { maxBitrate, maxFramerate, scaleResolutionDownBy } = this.getParameters().encodings[0]
      window.appliedEncodings.push({ maxBitrate, maxFramerate, scaleResolutionDownBy, sourceWidth: this.track.getSettings().width })
    }
  })()`)
  const result = await viewer.webContents.executeJavaScript(`(async () => {
    const el = id => document.getElementById(id)
    const video = el('video'), quality = el('quality'), stream = video.srcObject
    const initialFrames = video.getVideoPlaybackQuality().totalVideoFrames
    const controlling = () => el('control').getAttribute('aria-pressed') === 'true'
    const history = []
    const record = () => {
      const state = [el('mode').textContent, quality.value, el('quality-help').textContent].join(' / ')
      if (history.at(-1) !== state) history.push(state)
    }
    new MutationObserver(record).observe(document.body, { subtree: true, childList: true })
    const until = async (label, check, timeout = 12000) => {
      const deadline = performance.now() + timeout
      while (!check()) {
        if (performance.now() > deadline) throw Error([label, el('mode').textContent, el('stream-stats').textContent,
          el('quality-help').textContent, el('error-message').textContent].join(' | '))
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    }
    if (quality.value !== 'auto') throw Error('Expected automatic quality on a new connection')
    el('control').click()
    await until('acquire', controlling)
    let lossy = true, samples = 0, lost = 0
    const getStats = RTCPeerConnection.prototype.getStats
    RTCPeerConnection.prototype.getStats = async function(...args) {
      const reports = await getStats.apply(this, args)
      if (args.length) return reports
      const measured = new Map(reports)
      for (const [id, report] of measured) {
        if (report.type !== 'inbound-rtp' || report.kind !== 'video') continue
        samples++
        if (lossy) lost += 10
        measured.set(id, { ...report, packetsReceived: samples * 100, packetsLost: lost,
          framesDecoded: samples * 20, framesDropped: 0, totalDecodeTime: samples * 0.04,
          jitterBufferDelay: samples * 0.4, jitterBufferEmittedCount: samples * 20 })
      }
      return measured
    }
    const at = name => quality.value === 'auto' && !quality.disabled && el('stream-stats').textContent.includes('自动（' + name + '）')
    await until('lower quality', () => at('流畅') && video.videoWidth <= 960)
    const reducedWidth = video.videoWidth
    lossy = false
    await until('recover quality', () => at('均衡') && video.videoWidth > reducedWidth, 50000)
    const restoredWidth = video.videoWidth
    quality.value = 'sharp'
    quality.dispatchEvent(new Event('change'))
    await until('manual selection', () => quality.value === 'sharp' && !quality.disabled)
    lossy = true
    const start = samples
    await until('manual stability', () => samples >= start + 5)
    if (!controlling() || video.srcObject !== stream || quality.value !== 'sharp')
      throw Error(JSON.stringify({ controlling: controlling(), sameStream: video.srcObject === stream, quality: quality.value, history }))
    const frames = video.getVideoPlaybackQuality().totalVideoFrames - initialFrames
    if (frames < 10) throw Error('Video stopped presenting during the changes')
    return { simulatedLoss: true, reducedWidth, restoredWidth, manualOverride: true, retainedControl: true, frames }
  })()`)
  const encodings = await host.webContents.executeJavaScript('window.appliedEncodings') as RTCRtpEncodingParameters[]
  assert.deepEqual(encodings.map(entry => entry.maxBitrate), [1500000, 4000000, 6000000])
  assert.deepEqual(encodings.map(entry => entry.maxFramerate), [15, 30, 20])
  return { ...result, encodings }
}
