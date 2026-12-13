import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WriteRightPanelId } from '../../write/write-right-panel-state'
import { KubaiPanelRightClose } from '../icons/kubai-main-icons'
import { useRightTabHighlight } from '../workbench/use-right-tab-highlight'
import { WriteRightPanelIcon, writeRightPanelLabelKey } from './write-right-panel-meta'
import '../workbench/code-right-tabs.css'
import { WorkRightTabsOverflow } from './WorkRightTabsOverflow'

type Props = {
  tabs: readonly WriteRightPanelId[]
  activeId: WriteRightPanelId
  idPrefix: string
  onActivate: (id: WriteRightPanelId) => void
  onClose: (id: WriteRightPanelId) => void
  onCollapse: () => void
  actions?: ReactNode
}

export function WriteRightPanelTabs({
  tabs, activeId, idPrefix, onActivate, onClose, onCollapse, actions
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const listRef = useRef<HTMLDivElement>(null)
  const buttons = useRef(new Map<WriteRightPanelId, HTMLButtonElement>())
  const closing = useRef<WriteRightPanelId | null>(null)
  const { ref: highlightRef, reveal } = useRightTabHighlight()
  const tabOrder = tabs.join(',')
  const [overflow, setOverflow] = useState(false)
  const menuId = `${idPrefix}-open-tabs`

  useLayoutEffect(() => {
    const list = listRef.current
    const button = buttons.current.get(activeId)
    // The host chooses the successor, including when closing an inactive tab.
    if (closing.current && !buttons.current.has(closing.current)) {
      closing.current = null
      button?.focus({ preventScroll: true })
    }
    const target = button?.parentElement
    if (!list || !button || !target) {
      setOverflow(false)
      return
    }
    let live = true
    let width = list.clientWidth
    const updateFade = (): void => {
      list.toggleAttribute('data-work-tabs-fade', overflow && list.scrollLeft + list.clientWidth < list.scrollWidth - 1)
    }
    const measure = (): void => {
      if (!live) return
      // Compare against the space the list would have *without* the trigger.
      // Otherwise the last 28px + flex gap can keep the menu alive indefinitely.
      const trigger = overflow && list.nextElementSibling instanceof HTMLElement ? list.nextElementSibling : null
      const gap = trigger ? parseFloat(getComputedStyle(list.parentElement!).columnGap) || 0 : 0
      const available = list.clientWidth + (trigger?.offsetWidth ?? 0) + gap
      const needed = list.scrollWidth > available
      if (!needed && trigger && (trigger === document.activeElement ||
        document.getElementById(menuId)?.contains(document.activeElement))) {
        button.focus({ preventScroll: true })
      }
      setOverflow(needed)
      reveal(target, width === list.clientWidth)
      width = list.clientWidth
      updateFade()
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(list)
    // The viewport can stay the same size when labels or font metrics change.
    for (const chip of list.querySelectorAll('.ds-right-tab')) observer?.observe(chip)
    list.addEventListener('scroll', updateFade)
    window.addEventListener('resize', measure)
    return () => {
      live = false
      observer?.disconnect()
      list.removeEventListener('scroll', updateFade)
      list.removeAttribute('data-work-tabs-fade')
      window.removeEventListener('resize', measure)
    }
  }, [activeId, tabOrder, reveal, t, overflow, menuId])

  const close = (id: WriteRightPanelId): void => {
    closing.current = id
    onClose(id)
  }

  const navigate = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let next: WriteRightPanelId | undefined
    switch (event.key) {
      case 'ArrowRight': next = tabs[(index + 1) % tabs.length]; break
      case 'ArrowLeft': next = tabs[(index + tabs.length - 1) % tabs.length]; break
      case 'Home': next = tabs[0]; break
      case 'End': next = tabs[tabs.length - 1]; break
      case 'Delete':
        event.preventDefault()
        close(tabs[index])
        return
      default: return
    }
    event.preventDefault()
    if (!next) return
    buttons.current.get(next)?.focus({ preventScroll: true })
    onActivate(next)
  }

  return (
    <div className="ds-code-right-tabs ds-sidebar-surface-chrome ds-no-drag relative flex shrink-0 items-center">
      <div
        ref={listRef}
        role="tablist"
        aria-label={t('rightPanelTabs')}
        className="ds-code-right-tabs__list flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((id, index) => {
          const active = id === activeId
          const label = t(writeRightPanelLabelKey(id))
          const closeLabel = t('rightPanelCloseTab', { title: label })
          return (
            <div key={id} data-active={active} data-kind="panel" className="ds-right-tab group">
              <button
                ref={(node) => {
                  if (node) buttons.current.set(id, node)
                  else buttons.current.delete(id)
                }}
                type="button"
                role="tab"
                id={`${idPrefix}-tab-${id}`}
                aria-controls={`${idPrefix}-panel-${id}`}
                aria-selected={active}
                aria-label={label}
                tabIndex={active ? 0 : -1}
                onClick={() => onActivate(id)}
                onKeyDown={(event) => navigate(event, index)}
                className="ds-right-tab__select"
              >
                <WriteRightPanelIcon id={id} className="ds-right-tab__icon" />
                <span className="ds-right-tab__label">{label}</span>
              </button>
              <button
                type="button"
                aria-label={closeLabel}
                title={closeLabel}
                className="ds-right-tab__close"
                onClick={(event) => {
                  event.stopPropagation()
                  close(id)
                }}
              >
                <X aria-hidden className="h-3 w-3" strokeWidth={2} />
              </button>
            </div>
          )
        })}
        {tabs.length > 0 && <span ref={highlightRef} className="ds-right-tab-highlight" aria-hidden="true" />}
      </div>
      {overflow && (
        <WorkRightTabsOverflow menuId={menuId} tabs={tabs} activeId={activeId}
          onActivate={onActivate} onClose={onClose} />
      )}
      {actions}
      <button
        type="button"
        onClick={onCollapse}
        aria-label={t('rightPanelCollapse')}
        title={t('rightPanelCollapse')}
        className="ds-right-tabs__icon-button"
      >
        <KubaiPanelRightClose aria-hidden className="h-4 w-4" strokeWidth={1.8} />
      </button>
    </div>
  )
}
