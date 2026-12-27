import type { Design3dScene } from '@shared/design-3d'
import { mountViewerWithReader, type ViewerStatus } from './model-viewer'
import en from '../../../locales/en/common/design-canvas-chrome.json'
import zh from '../../../locales/zh/common/design-canvas-chrome.json'
import hi from '../../../locales/hi/common/design-canvas-chrome.json'
import ja from '../../../locales/ja/common/design-canvas-chrome.json'
import ko from '../../../locales/ko/common/design-canvas-chrome.json'
import ru from '../../../locales/ru/common/design-canvas-chrome.json'
import th from '../../../locales/th/common/design-canvas-chrome.json'

const locales = { en, zh, hi, ja, ko, ru, th }
const lang = navigator.language.split('-')[0] as keyof typeof locales
const t = locales[lang] ?? en
document.documentElement.lang = t === en ? 'en' : lang
const host = document.querySelector<HTMLDivElement>('#viewer')!
const message = document.getElementById('status')!
const controls = document.querySelector('nav')!
const hint = document.getElementById('hint')!
const labels = {
  loading: t.designModelViewerLoading, webgl: t.designModelViewerWebgl,
  invalid: t.designModelViewerInvalid, external: t.designModelViewerExternal,
  read: t.designModelViewerInvalid, complex: t.designModelViewerComplex
}
function setStatus(status: ViewerStatus): void {
  message.hidden = status === 'ready'
  controls.hidden = hint.hidden = !message.hidden
  message.textContent = status === 'ready' ? '' : labels[status]
  if (status === 'ready') showAnimationControls()
}

function embeddedBytes(): ArrayBuffer {
  const data = document.getElementById('model')!
  const text = data.textContent!
  data.remove()
  const bytes = new Uint8Array(text.length / 4 * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0))
  // Decode on base64 quartet boundaries without an additional model-sized string.
  for (let i = 0, offset = 0; i < text.length; i += 65536) {
    const chunk = atob(text.slice(i, i + 65536))
    for (let j = 0; j < chunk.length; j++) bytes[offset++] = chunk.charCodeAt(j)
  }
  return bytes.buffer
}

function button(label: string, action: () => void, symbol?: string, parent: HTMLElement = controls): HTMLButtonElement {
  const el = document.createElement('button')
  el.textContent = symbol ?? label
  el.title = label
  el.setAttribute('aria-label', label)
  el.addEventListener('click', action)
  parent.appendChild(el)
  return el
}

// The offline viewer shares the bounded player, without loading React or the editor.
function showAnimationControls(): void {
  const player = viewer.runtime()?.playback
  if (!player?.clips.length) return
  hint.classList.add('timeline')
  const clips = document.createElement('select')
  clips.setAttribute('aria-label', t.designModelEditClip)
  player.clips.forEach((clip, i) => clips.add(new Option(clip.name, String(i))))
  clips.onchange = () => player.play(clips.selectedIndex)
  hint.replaceChildren(clips)
  const toggle = button(t.designModelEditPlay, () => player.playing ? player.pause() : player.play(), '▶', hint)
  const stop = button(t.designModelEditStop, () => player.stop(), '■', hint)
  const loop = button(t.designModelEditLoop, () => player.setLoop(!player.loop), '↻', hint)
  const speed = document.createElement('select')
  speed.setAttribute('aria-label', t.designModelEditSpeed)
  for (const value of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2]) speed.add(new Option(`${value}×`, String(value)))
  speed.value = String(player.speed)
  speed.onchange = () => player.setSpeed(Number(speed.value))
  const seek = document.createElement('input')
  seek.type = 'range'
  seek.min = '0'
  seek.step = 'any'
  seek.setAttribute('aria-label', t.designModelEditSeek)
  seek.oninput = () => player.seek(seek.valueAsNumber)
  const time = document.createElement('span')
  hint.append(speed, seek, time)
  function refresh() {
    if (!player) return
    const label = player.playing ? t.designModelEditPause : t.designModelEditPlay
    if (toggle.title !== label) {
      toggle.title = label
      toggle.setAttribute('aria-label', label)
      toggle.textContent = player.playing ? 'Ⅱ' : '▶'
    }
    stop.disabled = !player.active
    loop.setAttribute('aria-pressed', String(player.loop))
    seek.max = String(player.duration)
    seek.valueAsNumber = player.time()
    time.textContent = `${player.time().toFixed(2)} / ${player.duration.toFixed(2)} s`
  }
  player.subscribe(refresh)
  refresh()
}

setStatus('loading')
const scene: Design3dScene = JSON.parse(document.getElementById('scene')!.textContent!)
const viewer = mountViewerWithReader(host, scene, async () => ({ ok: true, bytes: embeddedBytes() }), setStatus, canvas => {
  canvas?.setAttribute('aria-label', document.title || t.designModelViewerLabel)
  canvas?.setAttribute('aria-describedby', 'hint')
})
viewer.setInteractive(true)
hint.textContent = t.designModelViewerHint
button(t.designModelViewerReset, () => viewer.view('reset'))
button(t.designModelViewerFront, () => viewer.view('front'))
button(t.designModelViewerTop, () => viewer.view('top'))
button(t.designModelViewerZoomOut, () => viewer.zoom(1.25), '−')
button(t.designModelViewerZoomIn, () => viewer.zoom(0.8), '+')
window.addEventListener('pagehide', event => { if (!event.persisted) viewer.dispose() })
