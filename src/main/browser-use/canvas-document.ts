import { createHash, randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import type { CanvasPagePreview } from '../../shared/canvas-browser'
import { canvasExcerpt } from '../../shared/canvas-redaction'
import { isForbiddenCommitTarget, isLowRiskControl, SENSITIVE_FIELD } from './browser-use-manager-support'

// This function runs in a private Chromium world. It has no IPC, no Node and
// no caller-supplied code/selectors. A DOM identity is never a coordinate.
export type CanvasMutation = { version: string } & (
  | { kind: 'click'; index: number }
  | { kind: 'scroll'; x: number; y: number }
)

export function projectCanvasDocument(mutation?: CanvasMutation) {
  type Index = { next: number; elements: WeakMap<Element, number>; version: string; shape: string }
  const own = globalThis as typeof globalThis & { __kunCanvasIndex?: Index }
  const state = own.__kunCanvasIndex ??= { next: 0, elements: new WeakMap<Element, number>(), version: '', shape: '' }
  const width = innerWidth, height = innerHeight
  const blocked = 'input,textarea,select,option,form,iframe,object,embed,[contenteditable],[inert],[hidden],[aria-hidden="true"],[data-private],[data-sensitive]'
  const visible = (element: Element) => {
    if (element.closest(blocked) || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
    const r = element.getBoundingClientRect()
    if (r.width < 2 || r.height < 2 || r.left < 0 || r.top < 0 || r.right > width || r.bottom > height) return false
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return !!hit && element.contains(hit)
  }
  const candidates = document.querySelectorAll('button,h1,h2,h3,[role="status"],output')
  const targets: HTMLElement[] = []
  const nodes = []
  const overflow = candidates.length > 500
  for (let i = 0; i < Math.min(candidates.length, 500); i++) {
    const element = candidates[i]
    if (!(element instanceof HTMLElement) || !visible(element) || element.querySelector(blocked)) continue
    const button = element instanceof HTMLButtonElement
    const role = button ? 'button' as const : element.matches('h1,h2,h3') ? 'heading' as const : 'status' as const
    const name = element.innerText.trim().replace(/\s+/g, ' ')
    if (!name || name.length > 160) continue
    const rect = element.getBoundingClientRect()
    const disabled = element.matches(':disabled,[aria-disabled="true"]') || !!element.closest('[aria-disabled="true"]')
    const plain = button && element.type === 'button' && !element.form && !element.closest('a,label,[role="link"]') &&
      !element.querySelector('a,button,label,[role="link"]') && !element.hasAttribute('formaction') &&
      !element.hasAttribute('popovertarget') && !element.hasAttribute('commandfor') && !element.hasAttribute('aria-labelledby') &&
      (!element.hasAttribute('aria-label') || element.getAttribute('aria-label') === name)
    if (!state.elements.has(element)) state.elements.set(element, ++state.next)
    const identity = [element.id, element.getAttribute('name'), element.title, element.getAttribute('aria-label')].join(' ').slice(0, 512)
    nodes.push({ id: state.elements.get(element), role, name, identity, disabled, plain,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } })
    targets.push(element)
  }
  // Only one visible text node, never an input value, neighbouring text,
  // shadow tree or frame. Selection is only returned to the review dialog.
  const selected = window.getSelection()
  const anchor = selected?.anchorNode
  const selection = selected && !selected.isCollapsed && anchor?.nodeType === Node.TEXT_NODE &&
    selected.focusNode === anchor && anchor.parentElement && visible(anchor.parentElement)
    ? selected.toString().slice(0, 4096) : ''
  const shape = JSON.stringify([location.href, width, height, scrollX, scrollY, devicePixelRatio, nodes, overflow])
  if (shape !== state.shape) {
    state.shape = shape
    const nonce = new Uint32Array(4)
    crypto.getRandomValues(nonce)
    state.version = nonce.join('-')
  }
  if (mutation) {
    if (mutation.version !== state.version || document.visibilityState !== 'visible') return false
    // Validate and consume the exact DOM reference in a single task. Never
    // inject a trusted pointer or grant transient OS/file picker activation.
    state.shape = ''
    if (mutation.kind === 'click') {
      const node = nodes[mutation.index]
      if (overflow || !node?.plain || node.disabled || nodes.filter(n => n.role === 'button' && n.name === node.name).length !== 1) return false
      HTMLElement.prototype.click.call(targets[mutation.index])
    } else window.scrollBy({ left: mutation.x, top: mutation.y, behavior: 'instant' })
    return true
  }
  return { version: state.version, width, height, nodes, selection, overflow, visible: document.visibilityState === 'visible' }
}

export type CanvasSample = { page: CanvasPagePreview; version: string; indices: number[] }
const WORLD = 1213

async function project(guest: WebContents, mutation?: CanvasMutation) {
  const arg = mutation ? JSON.stringify(mutation) : ''
  const code = `(${projectCanvasDocument.toString()})(${arg})`
  const evaluation: Promise<ReturnType<typeof projectCanvasDocument>> = guest.executeJavaScriptInIsolatedWorld(WORLD, [{ code }], false)
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([evaluation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Canvas guest timeout')), 4000)
    })])
  } finally { clearTimeout(timer) }
}

export async function mutateCanvasDocument(guest: WebContents, mutation: CanvasMutation): Promise<boolean> {
  return await project(guest, mutation) === true
}

export async function sampleCanvasDocument(guest: WebContents, generation: number, origin: string,
  maxNodes: number, maxChars: number): Promise<CanvasSample> {
  const raw = await project(guest)
  if (!raw || raw === true || !raw.visible || raw.width < 1 || raw.height < 1) throw new Error('Canvas guest unavailable')
  const nodes: CanvasPagePreview['nodes'] = [], indices: number[] = []
  const revision = createHash('sha256').update(JSON.stringify([generation, raw.version, guest.getZoomFactor()])).digest('hex')
  let chars = 0, truncated = raw.overflow
  for (const [i, candidate] of raw.nodes.entries()) {
    const { name, identity, role, disabled, rect, plain } = candidate
    if (SENSITIVE_FIELD.test(`${name} ${identity}`) || canvasExcerpt(name) !== name || /[\w.-]+@[\w.-]+|\d{6,}/.test(name)) continue
    if (nodes.length >= Math.min(40, maxNodes) || (chars += name.length) > Math.min(3200, maxChars)) { truncated = true; break }
    const canClick = plain && !disabled && !raw.overflow && !isForbiddenCommitTarget(`${name} ${identity}`) &&
      isLowRiskControl(name) && raw.nodes.filter(n => n.role === 'button' && n.name === name).length === 1
    nodes.push({ name, role, disabled, rect, canClick })
    indices.push(i)
  }
  return { version: raw.version, indices, page: { revision, origin, generation, capture: randomUUID(),
    width: raw.width, height: raw.height, nodes, truncated, selection: canvasExcerpt(raw.selection) } }
}
