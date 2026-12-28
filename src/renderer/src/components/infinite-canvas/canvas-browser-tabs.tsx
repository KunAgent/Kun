import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactElement } from 'react'
import { ArrowUpRight, Plus, X } from 'lucide-react'
import type { BrowserPage, BrowserTab } from './canvas-browser-navigation'

type Tab = { id: number; page?: BrowserPage | null }
type Props = {
  zh: boolean
  active: boolean
  onSplit?: (url: string) => void
  children: (tab: BrowserTab) => ReactElement
}

type Drop = { id: number; to: number; split: boolean }

// Only ordinary cards have this component. Never pass URLs to the OS drag
// clipboard, or accept drops from other cards, webviews or applications.
export function BrowserTabs({ zh, active, onSplit, children }: Props): ReactElement {
  const [tabs, setTabs] = useState<Tab[]>([{ id: 0 }])
  const [selected, select] = useState(0)
  const next = useRef(1)
  const list = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointer: number; id: number; x: number; y: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  const [drop, setDrop] = useState<Drop>()
  const current = tabs.find(tab => tab.id === selected)!
  const addLabel = zh ? '新建标签页' : 'New tab'
  const closeLabel = zh ? '关闭标签页' : 'Close tab'
  const splitLabel = zh ? '拆到新窗口' : 'Move to new window'

  useLayoutEffect(() => {
    if (!active) { drag.current = null; setDrop(undefined); return }
    // Scroll the strip only, not the canvas containing it.
    const strip = list.current
    const tab = strip?.querySelector<HTMLElement>('[aria-selected=true]')?.parentElement
    if (!strip || !tab) return
    if (tab.offsetLeft < strip.scrollLeft) strip.scrollLeft = tab.offsetLeft
    else if (tab.offsetLeft + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = tab.offsetLeft + tab.offsetWidth - strip.clientWidth
    }
  }, [active, selected, tabs.length])

  function add(): void {
    const id = next.current++
    setTabs(items => [...items, { id }])
    select(id)
  }
  function close(id: number): void {
    const index = tabs.findIndex(tab => tab.id === id)
    if (id === selected) {
      if (tabs.length === 1) add()
      else select((tabs[index + 1] ?? tabs[index - 1]).id)
    }
    setTabs(items => items.filter(tab => tab.id !== id))
  }
  function split(tab: Tab): void {
    // page comes exclusively from validated navigation, never the address draft.
    if (!active || !onSplit || !tab.page?.url) return
    onSplit(tab.page.url)
    close(tab.id)
  }
  function move(from: number, to: number): void {
    if (from === to || !tabs[to]) return
    setTabs(items => {
      const copy = [...items]
      copy.splice(to, 0, ...copy.splice(from, 1))
      return copy
    })
  }
  function destination(event: PointerEvent, tab: Tab): Drop | undefined {
    const start = drag.current, strip = list.current
    if (!active || !strip || !start || tab.id !== start.id || event.pointerId !== start.pointer) return
    const { clientX: x, clientY: y } = event
    if (!start.moved && Math.hypot(start.x - x, start.y - y) < 5) return
    start.moved = true
    // Client coordinates already include canvas zoom.
    const box = strip.closest('.canvas-browser')!.getBoundingClientRect()
    const outside = x < box.left || x > box.right || y < box.top || y > box.bottom
    const to = Array.from(strip.children).findIndex(el => x <= el.getBoundingClientRect().right)
    return { id: tab.id, to: to < 0 ? tabs.length - 1 : to, split: outside && !!onSplit && !!tab.page }
  }
  function cancel(): void { drag.current = null; setDrop(undefined) }

  return <>
    <div className="canvas-browser-tabs" onKeyDown={e => {
      if (e.key === 'Escape') cancel()
      e.stopPropagation()
    }}>
      <div role="tablist" aria-label={zh ? '网页标签' : 'Browser tabs'} ref={list}>
        {tabs.map((tab, index) => {
          const label = tab.page?.title || (tab.page ? new URL(tab.page.url).host : (zh ? '空白页' : 'Blank tab'))
          return <div className="canvas-browser-tab" key={tab.id} data-drop={drop && !drop.split && drop.to === index}
            data-drag={drop?.id === tab.id}>
            <button type="button" role="tab" aria-selected={selected === tab.id} title={tab.page?.url || label}
              onClick={e => { if (active && (!e.detail || !suppressClick.current)) select(tab.id) }}
              onKeyDown={e => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
                e.preventDefault()
                const to = index + (e.key === 'ArrowLeft' ? -1 : 1)
                if (!tabs[to]) return
                if (e.shiftKey) move(index, to)
                else {
                  select(tabs[to].id)
                  list.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[to]?.focus()
                }
              }}
              onPointerDown={e => {
                if (!active || e.button !== 0 || e.defaultPrevented || drag.current) return
                suppressClick.current = false
                drag.current = { pointer: e.pointerId, id: tab.id, x: e.clientX, y: e.clientY, moved: false }
                e.currentTarget.setPointerCapture?.(e.pointerId)
              }}
              onPointerMove={e => { if (drag.current) setDrop(destination(e, tab)) }}
              onPointerUp={e => {
                if (drag.current?.pointer !== e.pointerId) return
                const target = destination(e, tab)
                cancel()
                if (!target) return
                suppressClick.current = true
                if (target.split) split(tab)
                else move(index, target.to)
              }}
              onPointerCancel={cancel} onLostPointerCapture={cancel}>{label}</button>
            <button type="button" title={closeLabel} aria-label={`${closeLabel}: ${label}`} onClick={() => close(tab.id)}><X /></button>
          </div>
        })}
      </div>
      <button type="button" title={addLabel} aria-label={addLabel} onClick={add}><Plus /></button>
      {onSplit && <button type="button" title={splitLabel} aria-label={splitLabel} disabled={!current.page}
        data-drop={drop?.split} onClick={() => split(current)}><ArrowUpRight /></button>}
      {drop?.split && <span>{splitLabel}</span>}
    </div>
    {/* Reordering live Electron elements would detach and recreate their guests.
        Always render panes in creation order, independently of the tab strip. */}
    {[...tabs].sort((a, b) => a.id - b.id).map(({ id }) =>
      <div className="canvas-browser-pane" key={id} inert={selected !== id} aria-hidden={selected !== id}>
        {children({ initial: id === 0, selected: id === selected, onPage: page => {
          setTabs(items => items.map(item => item.id === id ? { id, page } : item))
        } })}
      </div>)}
  </>
}
