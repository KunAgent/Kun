import { RailReopenButton } from '../workbench/rail-collapse'
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Users, Group, ArrowLeft, Check, ChevronLeft, ChevronRight, CornerDownLeft, Link2, Maximize, Minimize,
  Minus, MousePointer2, PenLine, Undo2, X
} from 'lucide-react'
import {
  KubaiFileText as FileText, KubaiGlobe as Globe2, KubaiHand as Hand, KubaiLayoutGrid as LayoutGrid,
  KubaiMessagesSquare as MessageSquare, KubaiPanelLeft as PanelLeftOpen, KubaiPlus as Plus,
  KubaiSearch as Search, KubaiTerminal as Terminal, KubaiPanelRight, KubaiFocus
} from '../icons/kubai-main-icons'
import { kinds, leaf, type Board, type Card, type Kind, type Tool } from './canvas-model'

export const icons = { team: Users, browser: Globe2, terminal: Terminal, agent: MessageSquare, file: FileText }
export function kindName(kind: Kind, zh: boolean): string {
  return (zh ? { team: '团队', browser: '浏览器', terminal: '终端', agent: '会话', file: '文件' } :
    { team: 'Team', browser: 'Browser', terminal: 'Terminal', agent: 'Session', file: 'File' })[kind]
}
export function cardName(card: Card, zh: boolean, siblings?: Card[]): string {
  const detail = card.name || card.title || card.path || card.url
  const matches = siblings?.filter(c => c.kind === card.kind && (c.name || c.title || c.path || c.url) === detail)
  const number = matches && matches.length > 1 ? ` ${matches.findIndex(c => c.id === card.id) + 1}` : ''
  return kindName(card.kind, zh) + number + (detail ? ` · ${detail}` : '')
}

type WindowListProps = { cards: Card[]; locate: (id: string) => void; selected?: string }
export function WindowList({ cards, locate, selected }: WindowListProps): ReactElement {
  const zh = useTranslation('common').i18n.language.startsWith('zh')
  return <div className="ic-list">{cards.map(card => {
    const Icon = icons[card.kind]
    const title = cardName(card, zh, cards)
    const unsent = zh ? '有未发送的草稿' : 'Unsent draft'
    return <button key={card.id} title={title} aria-current={card.id === selected ? 'true' : undefined}
      onClick={() => locate(card.id)}>
      <Icon /><span>{title}</span>{card.draft && <i role="img" aria-label={unsent} title={unsent} />}
    </button>
  })}</div>
}

export function NameEditor({ value, placeholder, save, cancel }: {
  value: string; placeholder: string; save: (name: string) => void; cancel: () => void
}): ReactElement {
  const [name, setName] = useState(value)
  return <input className="ic-edit" autoFocus maxLength={100} value={name} placeholder={placeholder} aria-label={placeholder}
    onFocus={event => event.currentTarget.select()} onChange={event => setName(event.currentTarget.value)}
    onBlur={() => save(name.trim())} onKeyDown={event => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Enter') event.currentTarget.blur()
      if (event.key === 'Escape') cancel()
    }} />
}

export function CanvasHeader({ present, togglePresentation, showAll, empty, inspector, toggleInspector, focused, switchFocus, board, status, rename, add, find, expand, back, arrange, restore, zh }: {
  present: boolean; togglePresentation: () => void; showAll: () => void; empty: boolean; inspector: boolean; toggleInspector: () => void
  board: Board; status: 'saving' | 'saved' | 'failed'; rename: (name: string) => void
  add: () => void; find: () => void; expand?: () => void; back?: () => void; zh: boolean
  focused?: string; switchFocus: (offset: number) => void
  arrange: () => void; restore?: () => void
}): ReactElement {
  const [editing, setEditing] = useState(false)
  const fallback = zh ? '未命名画布' : 'Untitled canvas'
  const path = leaf(board.root)
  const findTitle = zh ? '查找' : 'Find'
  const addTitle = zh ? '添加内容' : 'Add content'
  const backTitle = zh ? '返回画布' : 'Back to canvas'
  const index = board.cards.findIndex(c => c.id === focused)
  const prev = zh ? '上一个窗口' : 'Previous window'
  const next = zh ? '下一个窗口' : 'Next window'
  const layoutTitle = restore ? (zh ? '撤销整理' : 'Undo tidy') : (zh ? '整理窗口' : 'Tidy windows')
  const full = present ? (zh ? '退出全屏' : 'Exit full screen') : (zh ? '全屏' : 'Full screen')
  const right = inspector ? (zh ? '收起右侧栏' : 'Hide right sidebar') : (zh ? '展开右侧栏' : 'Show right sidebar')
  const fitTitle = zh ? '全览' : 'Fit all'
  const fullscreen = <button className="ds-no-drag ic-present" aria-label={full} title={full} aria-pressed={present}
    disabled={empty && !present} onClick={togglePresentation}>
    {present ? <Minimize /> : <Maximize />}<span>{full}</span>{present && !back && <kbd>Esc</kbd>}
  </button>
  if (present || back) {
    const title = index >= 0 ? cardName(board.cards[index], zh, board.cards) : board.name || fallback
    return <header className="ic-head ic-show-head ds-drag">
      {back && <button className="ds-no-drag ic-back" aria-label={backTitle} title={`${backTitle} (Esc)`}
        aria-keyshortcuts="Escape" onClick={back}><ArrowLeft /><span>{backTitle}</span><kbd>Esc</kbd></button>}
      <div className="ic-crumbs"><strong title={title}>{title}</strong></div>
      {back && board.cards.length > 1 && <div className="ic-focus-nav ds-no-drag">
        <button title={`${prev} (←)`} aria-label={prev} aria-keyshortcuts="ArrowLeft" onClick={() => switchFocus(-1)}><ChevronLeft /></button>
        <span aria-live="polite">{index + 1} / {board.cards.length}</span>
        <button title={`${next} (→)`} aria-label={next} aria-keyshortcuts="ArrowRight" onClick={() => switchFocus(1)}><ChevronRight /></button>
      </div>}
      {!back && <button className="ds-no-drag ic-present-fit" aria-label={fitTitle} aria-keyshortcuts="0"
        title={`${fitTitle} (0)`} onClick={showAll}><KubaiFocus /><span>{fitTitle}</span></button>}
      {fullscreen}
    </header>
  }
  return <header className="ic-head ds-drag">
    {expand && <button className="ds-no-drag" aria-label={zh ? '展开侧栏' : 'Expand sidebar'} onClick={expand}><PanelLeftOpen /></button>}
    <div className="ic-crumbs ds-no-drag">
      <span title={board.root}>{path || board.root}</span><span>/</span>
      {editing ? <NameEditor value={board.name} placeholder={fallback} save={name => { rename(name); setEditing(false) }}
        cancel={() => setEditing(false)} /> : <button title={zh ? '重命名画布' : 'Rename canvas'} onClick={() => setEditing(true)}>
          <strong>{board.name || fallback}</strong></button>}
    </div>
    <div className="ic-save" data-status={status} title={status === 'failed' ? (zh ? '本地存储不可用或空间不足' : 'Local storage unavailable or full') : undefined}>
      {status === 'saved' && <Check />}
      {status === 'saved' ? (zh ? '已保存' : 'Saved') : status === 'saving' ? (zh ? '保存中…' : 'Saving…') : (zh ? '未保存' : 'Not saved')}
    </div>
    {board.cards.length > 1 && <button className="ds-no-drag ic-arrange" data-undo={!!restore}
      onClick={restore ?? arrange} aria-label={layoutTitle} title={layoutTitle}>
      {restore ? <Undo2 /> : <LayoutGrid />}<span>{layoutTitle}</span>
    </button>}
    <button className="ds-no-drag ic-find" disabled={!board.cards.length} onClick={find} aria-label={findTitle}
      aria-keyshortcuts="F" title={`${findTitle} (F)`}><Search /><span>{findTitle}</span><kbd>F</kbd></button>
    <RailReopenButton />
    <button className="ds-no-drag ic-inspector-toggle" aria-label={right} title={right} aria-expanded={inspector} onClick={toggleInspector}><KubaiPanelRight /></button>
    <button className="ds-no-drag ic-primary" onClick={add} aria-label={addTitle} title={addTitle}><Plus /><span>{addTitle}</span></button>
    {fullscreen}
  </header>
}

export const tools = [
  ['select', MousePointer2, '选择', 'Select', 'V'], ['pan', Hand, '平移', 'Pan', 'H'],
  ['pen', PenLine, '画笔', 'Draw', 'P'], ['link', Link2, '引用', 'Reference', 'L'],
  ['group', Group, '框选分区', 'Group windows', 'G']
] as const
export function Toolbar({ zh, tool, choose, zoom, scale, overview, empty }: {
  zh: boolean; tool: Tool; choose: (tool: Tool) => void; zoom: number; scale: (level: number) => void
  overview: () => void; empty: boolean
}): ReactElement {
  return <><div className="ic-toolbar" role="group" aria-label={zh ? '画布工具' : 'Canvas tools'}>
    {tools.map(([id, Icon, cn, en, shortcut]) => <button key={id} aria-pressed={tool === id}
      title={`${zh ? cn : en} (${shortcut})`} aria-keyshortcuts={shortcut} disabled={(id === 'link' || id === 'group') && empty}
      aria-label={zh ? cn : en} onClick={() => choose(id)}><Icon /><span>{zh ? cn : en}</span></button>)}
  </div>
  <div className="ic-toolbar ic-zoom" role="group" aria-label={zh ? '缩放' : 'Zoom'}>
    <button disabled={zoom <= 0.05} aria-label={zh ? '缩小' : 'Zoom out'} title={zh ? '缩小 (−)' : 'Zoom out (−)'} onClick={() => scale(zoom / 1.2)}><Minus /></button>
    <button className="ic-percent" onClick={() => scale(1)} title={zh ? '原始大小 (1)' : 'Actual size (1)'}>{Math.round(zoom * 100)}%</button>
    <button disabled={zoom >= 2.5} aria-label={zh ? '放大' : 'Zoom in'} title={zh ? '放大 (+)' : 'Zoom in (+)'} onClick={() => scale(zoom * 1.2)}><Plus /></button>
    <button onClick={overview} aria-label={zh ? '全览' : 'Fit all'} title={zh ? '全览 (0)' : 'Fit all (0)'}><KubaiFocus /><span>{zh ? '全览' : 'Fit all'}</span><kbd>0</kbd></button>
  </div></>
}

export function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }): ReactElement {
  const panel = useRef<HTMLDivElement>(null)
  const zh = useTranslation('common').i18n.language.startsWith('zh')
  useEffect(() => {
    const previous = document.activeElement
    const dialog = panel.current
    dialog?.querySelector<HTMLElement>('input, textarea, [data-initial], select')?.focus()
    if (!dialog?.contains(document.activeElement)) dialog?.focus()
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }) }
  }, [])
  return <div className="ic-shade" onPointerDown={event => { if (event.target === event.currentTarget) close() }}>
    <div className="ic-sheet" role="dialog" aria-modal="true" aria-label={title} ref={panel} tabIndex={-1} onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) close()
      if (event.key !== 'Tab') return
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input,textarea,select,button:not(:disabled):not([tabindex="-1"])'))
      const edge = event.shiftKey ? items[0] : items.at(-1)
      if (event.target === edge || event.target === panel.current) {
        event.preventDefault(); (event.shiftKey ? items.at(-1) : items[0])?.focus()
      }
    }}>
      <div className="ic-row"><strong>{title}</strong><button onClick={close} aria-label={zh ? '关闭' : 'Close'}><X /></button></div>
      {children}
    </div>
  </div>
}

type AddProps = { root: string; zh: boolean; add: (kind: Kind) => void }
export function EmptyCanvas({ root, zh, add }: AddProps): ReactElement {
  const hints = zh ? ['预览本地服务或网页', '在项目目录运行命令', '新建或继续 Code 任务', '打开项目中的文件']
    : ['Preview a site or local app', 'Run commands in this folder', 'Start or resume a Code task', 'Browse project files']
  return <div className="ic-welcome ic-quick">
    <h2>{zh ? '添加第一个窗口' : 'Add your first window'}</h2>
    <p title={root}>{zh ? `在 ${leaf(root)} 中，选择从哪里开始` : `Choose a starting point in ${leaf(root)}`}</p>
    <div className="ic-launchers">{kinds.map((kind, i) => {
      const Icon = icons[kind]
      return <button key={kind} aria-label={kindName(kind, zh)} data-launch={kind} onClick={() => add(kind)}>
        <Icon /><span>{kindName(kind, zh)}<small>{hints[i]}</small></span>
      </button>
    })}
    </div>
  </div>
}

function moveRow(event: React.KeyboardEvent<HTMLButtonElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const rows = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('.ic-kind') ?? [])
  if (!rows.length) return
  event.preventDefault()
  rows[(rows.indexOf(event.currentTarget) + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].focus()
}

export function AddContent({ root, zh, add, close }: AddProps & { close: () => void }): ReactElement {
  const hints = zh ? ['打开网页或本地预览', `从 ${leaf(root)} 启动`, '新建或选择此目录的会话', '浏览目录，预览文本与图片'] :
    ['Open a page or local preview', `Start in ${leaf(root)}`, 'Start or select a session here', 'Browse text files and images']
  return <Sheet title={zh ? '添加内容' : 'Add content'} close={close}>
    <p className="ic-root-path" title={root}>{root}</p>
    {kinds.map((kind, i) => {
      const Icon = icons[kind]
      return <button className="ic-kind" key={kind} aria-label={kindName(kind, zh)} data-initial={i === 0 ? '' : undefined}
        onKeyDown={moveRow} onClick={() => add(kind)}><Icon /><div>{kindName(kind, zh)}<small>{hints[i]}</small></div><ChevronRight /></button>
    })}
  </Sheet>
}

export function FindContent({ cards, zh, locate, close }: WindowListProps & { zh: boolean; close: () => void }): ReactElement {
  const listId = useId()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const matches = cards.filter(c => [cardName(c, zh, cards), c.title, c.url, c.path].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const active = Math.min(index, matches.length - 1)
  const optionId = active >= 0 ? `${listId}-${active}` : undefined
  const placeholder = zh ? '名称、地址或文件路径' : 'Name, URL or file path'
  useEffect(() => {
    if (optionId) document.getElementById(optionId)?.scrollIntoView?.({ block: 'nearest' })
  }, [optionId])
  return <Sheet title={zh ? '查找画布窗口' : 'Find windows'} close={close}>
    <input role="combobox" aria-label={placeholder} aria-controls={listId} aria-expanded="true" aria-autocomplete="list"
      aria-activedescendant={optionId} value={query} placeholder={placeholder}
      onChange={e => { setQuery(e.target.value); setIndex(0) }} onKeyDown={e => {
        if (e.nativeEvent.isComposing || !matches.length) return
        if (e.key === 'Enter') locate(matches[active].id)
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          setIndex((active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
        }
      }} />
    <div className="ic-list ic-results" role="listbox" id={listId} aria-label={zh ? '窗口' : 'Windows'}>
      {matches.map((card, i) => {
        const Icon = icons[card.kind]
        const label = cardName(card, zh, cards)
        return <button key={card.id} id={`${listId}-${i}`} role="option" tabIndex={-1} aria-selected={i === active}
          title={label} onMouseDown={e => e.preventDefault()} onClick={() => locate(card.id)}>
          <Icon /><span>{label}</span>{i === active && <CornerDownLeft />}
        </button>
      })}
    </div>
    {matches.length ? <p className="ic-find-help">{zh ? '↑ ↓ 选择窗口　↵ 定位　Esc 关闭' : '↑ ↓ Select　↵ Locate　Esc Close'}</p>
      : <p role="status">{zh ? '没有匹配的窗口，试试窗口类型或文件名' : 'No matches. Try a window type or filename.'}</p>}
  </Sheet>
}
