import type { CanvasControl, CanvasPagePreview } from '@shared/canvas-browser'
import { canvasExcerpt } from '@shared/canvas-redaction'
import { defaultInk } from './canvas-ink'
import { bounds, inkId, strokeOrigin, type Board, type Box, type Card, type Reference, type Stroke } from './canvas-model'
import { safeFile } from './canvas-storage'

export type Selection = Pick<Reference, 'lines' | 'columns' | 'message' | 'selection' | 'process'> & { displayed?: string }
export type Source = { element: HTMLElement; select: (previous?: Reference) => Selection }
export type Sources = Map<string, Source>
export type Evidence = Selection & {
  card?: Card; frame?: Box; page?: CanvasPagePreview; version?: string; observed: number
  strokes: Stroke[]; truncated?: boolean; stale?: boolean
}

// Only accept a range wholly inside one visible message or the file preview.
// Never use a host selection to infer a selection inside a webview or a PTY.
export function selectedText(body: HTMLElement, kind: Card['kind'], previous?: Reference): Selection {
  const sel = window.getSelection()
  const range = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : undefined
  if (kind === 'agent') {
    const messages = [...body.querySelectorAll<HTMLElement>('[data-message-id]')]
    const message = messages.find(el => range && el.contains(range.commonAncestorContainer))
    if (message && !previous?.message) return { message: message.dataset.messageId, selection: range?.toString() }
    const old = messages.find(el => el.dataset.messageId === previous?.message)
    return old && previous?.selection && old.innerText.includes(previous.selection)
      ? { message: previous.message, selection: previous.selection } : {}
  }
  if (kind !== 'file') return {}
  const pre = body.querySelector('pre')
  if (!pre) return {}
  const displayed = pre.textContent ?? ''
  if (previous || !range || !pre.contains(range.commonAncestorContainer)) return { displayed, lines: previous?.lines, columns: previous?.columns }
  const before = range.cloneRange()
  before.selectNodeContents(pre); before.setEnd(range.startContainer, range.startOffset)
  const prefix = before.toString().split('\n'), excerpt = range.toString().split('\n')
  const left = prefix.at(-1)!.length, right = excerpt.at(-1)!.length + (excerpt.length === 1 ? left : 0)
  return { displayed, lines: [prefix.length, prefix.length + excerpt.length - 1], columns: [left, right] }
}

export function fileSelection(content: string, { lines, columns }: Selection): string {
  if (!lines || !columns) return ''
  const selected = content.split('\n').slice(lines[0] - 1, lines[1])
  if (selected.length !== lines[1] - lines[0] + 1) return ''
  selected[selected.length - 1] = selected.at(-1)!.slice(0, columns[1])
  selected[0] = selected[0].slice(columns[0])
  return selected.join('\n')
}

export async function fileVersion(root: string, path: string, selection: Selection, zh: boolean): Promise<Partial<Evidence>> {
  const unavailable = new Error(zh ? '文件不可用，请重新打开原工作区内的文件。' : 'Reopen the file in its original workspace.')
  if (!safeFile(path)) throw unavailable
  // A ./ prefix disables the preview service's basename fallback. It resolves
  // symlinks and enforces the canonical workspace boundary in the main process.
  const payload = { workspaceRoot: root, path: `./${path}` }
  const image = /\.(avif|png|jpe?g|gif|webp|ico|bmp|heic|tiff?)$/i.test(path)
  const file = image ? await window.kunGui.readWorkspaceImage(payload)
    : await window.kunGui.readWorkspaceFile({ ...payload, maxBytes: 256 * 1024 })
  if (!file.ok) throw unavailable
  const text = 'content' in file ? file.content : undefined
  const bytes = new TextEncoder().encode(JSON.stringify([file.path, file.size, 'mtimeMs' in file ? file.mtimeMs : null,
    'dataUrl' in file ? file.dataUrl : text]))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const version = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('')
  return { version, truncated: 'truncated' in file && file.truncated,
    stale: text !== undefined && selection.displayed !== undefined && text !== selection.displayed,
    selection: text === undefined ? '' : fileSelection(text, selection) }
}

function viewport(element: HTMLElement): Box | undefined {
  const view = element.querySelector('webview'), card = element.closest<HTMLElement>('[data-window]')
  if (!view || !card) return
  const a = card.getBoundingClientRect(), b = view.getBoundingClientRect()
  if (!b.width || !b.height || !a.width || !a.height) return
  const dx = card.offsetWidth / a.width, dy = card.offsetHeight / a.height
  return { x: (b.x - a.x) * dx, y: (b.y - a.y) * dy, width: b.width * dx, height: b.height * dy }
}

export function visibleInk(board: Board, id: string): Stroke[] {
  return board.strokes.filter(s => (s.anchor ?? inkId) === id && strokeOrigin(s, board.cards))
}
export async function collectEvidence(board: Board, sources: Sources, id: string, zh: boolean,
  previous?: Reference, initial?: Selection): Promise<Evidence> {
  const card = board.cards.find(c => c.id === id), source = sources.get(id)
  const changed = new Error(zh ? '来源或页面已变更，请从来源窗口重新连接。' : 'The source changed. Reconnect from the source window.')
  const strokes = visibleInk(board, id)
  if (id === inkId && strokes.length) return { strokes, observed: Date.now() }
  if (!card || card.kind === 'team' || !source || (previous && (previous.sourcePath !== card.path || previous.sourceThread !== card.threadId ||
      previous.instance !== card.instance || previous.sourceUrl !== card.url))) throw changed
  const picked = initial ?? source.select(previous)
  const evidence: Evidence = { card, strokes, observed: Date.now(), process: picked.process,
    message: picked.message, lines: picked.lines, columns: picked.columns, selection: picked.selection }
  if (card.kind === 'terminal' && previous && (!picked.process || previous.process !== picked.process)) throw changed
  if (card.kind === 'agent' && previous?.message && picked.message !== previous.message) throw changed
  if (card.kind === 'file' && card.path) Object.assign(evidence, await fileVersion(board.root, card.path, picked, zh))
  if (card.kind === 'browser' && card.managed) {
    if (!card.instance) throw changed
    const result = await window.kunGui.canvasBrowser({ op: 'inspect', instance: card.instance })
    if (!result.ok || !result.page || (previous && previous.generation !== result.page.generation)) throw changed
    evidence.frame = viewport(source.element)
    evidence.page = result.page
    evidence.version = result.page.revision
    evidence.selection = result.page.selection
    evidence.truncated = result.page.truncated
  }
  evidence.selection = canvasExcerpt(evidence.selection ?? '')
  if (evidence.selection.length > 4000) { evidence.selection = evidence.selection.slice(0, 4000); evidence.truncated = true }
  return evidence
}

// Card pixels include the title, address bar and mobile letterboxing. Map to
// the guest's *current* CSS viewport. This never creates an executable ref.
export function inkCandidates(stroke: Stroke, page: CanvasPagePreview, frame: Box): CanvasControl[] {
  if (!stroke.evidence || stroke.evidence !== page.revision) return []
  const area = bounds([], [{ ...stroke, anchor: undefined }])!
  const end = stroke.points.at(-1)!
  return page.nodes.filter(({ rect }) => {
    const x = frame.x + rect.x * frame.width / page.width, y = frame.y + rect.y * frame.height / page.height
    const w = rect.width * frame.width / page.width, h = rect.height * frame.height / page.height
    if (stroke.shape === 'arrow' || stroke.points.length === 1) return end.x >= x && end.x <= x + w && end.y >= y && end.y <= y + h
    return x + w / 2 >= area.x && x + w / 2 <= area.x + area.width && y + h / 2 >= area.y && y + h / 2 <= area.y + area.height
  })
}

export const defaultFields = { selection: true, ink: true, controls: false }
export function describeEvidence(e: Evidence, zh: boolean, fields = defaultFields, inkIds?: string[]): string {
  const { card, page, frame } = e
  // Team windows are status views, not quotable sources.
  if (card?.kind === 'team') return ''
  const label = card ? (zh ? { browser: '浏览器', terminal: '终端', agent: '会话', file: '文件' }
    : { browser: 'Browser', terminal: 'Terminal', agent: 'Session', file: 'File' })[card.kind] : (zh ? '画布标注' : 'Canvas drawing')
  const lines = [`[${label}${card?.name ? ` · ${card.name}` : ''}]`]
  if (card?.url) lines.push(new URL(card.url).origin)
  if (card?.path) lines.push(card.path + (e.lines && fields.selection ? ` : L${e.lines[0]}–${e.lines[1]}` : ''))
  if (card?.kind === 'terminal') lines.push(zh ? '启动目录：当前工作区（非实时 cwd）' : 'Started in this workspace (not live cwd)')
  if (e.version) lines.push(`${zh ? '版本' : 'Version'}: ${e.version.slice(0, 12)}`)
  if (fields.selection && e.selection) lines.push(e.selection)
  const nodeText = (n: CanvasControl) => `${n.role} · ${n.name}${n.disabled ? (zh ? '（禁用）' : ' (disabled)') : ''}`
  const strokes = fields.ink ? e.strokes.filter(s => !inkIds || inkIds.includes(s.id)).slice(-10) : []
  if (strokes.length) {
    lines.push(zh ? '标注（窗口左上角 px，仅作线索）：' : 'Annotations (window px, hints only):')
    if (card) lines.push(`${Math.round(card.width)} × ${Math.round(card.height)}`)
    for (const s of strokes) {
      const box = bounds([], [{ ...s, anchor: undefined }])!, color = s.color ?? defaultInk.color
      const [a, b] = s.points
      if (s.shape === 'arrow' && b) lines.push(`${zh ? '箭头' : 'Arrow'} ${color}: (${Math.round(a.x)}, ${Math.round(a.y)}) → (${Math.round(b.x)}, ${Math.round(b.y)})`)
      else lines.push(`${s.shape === 'rect' ? (zh ? '矩形' : 'Rectangle') : (zh ? '手绘' : 'Freehand')} ${color}: x=${Math.round(box.x)}, y=${Math.round(box.y)}, w=${Math.round(box.width)}, h=${Math.round(box.height)}`)
      if (!page || !frame) continue
      const matches = inkCandidates(s, page, frame)
      if (s.evidence !== page.revision) lines.push(zh ? '历史标注，未绑定当前页面' : 'Historical mark; no current target')
      else if (matches.length === 1 && page.nodes.filter(n => n.role === matches[0].role && n.name === matches[0].name).length === 1) {
        lines.push(`${zh ? '候选' : 'Candidate'}: ${nodeText(matches[0])}`)
      } else lines.push(matches.length ? (zh ? '目标不唯一，请人工选择' : 'Ambiguous; ask the user to choose') : (zh ? '仅范围' : 'Region only'))
    }
  }
  if (fields.controls && page) {
    lines.push(...page.nodes.map(nodeText))
    const names = page.nodes.filter(n => n.role === 'button').map(n => n.name)
    if (new Set(names).size !== names.length) lines.push(zh ? '同名按钮不可自动操作，请手动选择。' : 'Buttons with duplicate names cannot be operated. Choose manually.')
  }
  const result = canvasExcerpt(lines.join('\n'))
  return e.truncated || result.length > 7990 ? result.slice(0, 7980) + (zh ? '\n[已截取]' : '\n[truncated]') : result
}
