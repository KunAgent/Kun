import { useCallback, useLayoutEffect, useState, type KeyboardEvent, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WriteRightPanelId } from '../../write/write-right-panel-state'
import { useComposerPickerPopover } from '../chat/use-composer-picker-popover'
import { WriteRightPanelIcon, writeRightPanelLabelKey } from './write-right-panel-meta'
import './work-right-tabs-overflow.css'

type Props = {
  menuId: string
  tabs: readonly WriteRightPanelId[]
  activeId: WriteRightPanelId
  onActivate: (id: WriteRightPanelId) => void
  onClose: (id: WriteRightPanelId) => void
}

export function WorkRightTabsOverflow({ menuId, tabs, activeId, onActivate, onClose }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [open, setOpen] = useState(false)
  const dismiss = useCallback(() => setOpen(false), [])
  const { triggerRef, menuRef, menuStyle } = useComposerPickerPopover({
    open, onClose: dismiss, align: 'end', preferredSide: 'below', preferredWidth: 213,
    estimatedHeight: 39 + tabs.length * 34, maximumHeight: 345,
    horizontalBoundarySelector: '.ds-code-right-tabs'
  })
  const label = t('workOpenTabs')
  const positioned = menuStyle.left !== undefined
  const order = tabs.join(',')

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!open || !positioned || !menu || menu.contains(document.activeElement)) return
    const current = menu.querySelector<HTMLButtonElement>('[aria-checked="true"]')
    current?.focus({ preventScroll: true })
    current?.scrollIntoView?.({ block: 'nearest' })
  }, [open, positioned, order, menuRef])

  function returnToTrigger(): void {
    dismiss()
    triggerRef.current?.focus({ preventScroll: true })
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>, index: number): void {
    if (event.key === 'Tab') {
      // Resume native tab order from the strip, not the end of the portal.
      returnToTrigger()
      return
    }
    let next: number
    switch (event.key) {
      case 'Escape':
        event.preventDefault()
        event.stopPropagation()
        returnToTrigger()
        return
      case 'Delete':
        event.preventDefault()
        event.stopPropagation()
        onClose(tabs[index])
        return
      case 'ArrowRight':
      case 'ArrowLeft': {
        event.preventDefault()
        event.stopPropagation()
        const role = event.key === 'ArrowRight' ? 'menuitem' : 'menuitemradio'
        event.currentTarget.querySelector<HTMLButtonElement>(`[role="${role}"]`)?.focus()
        return
      }
      case 'ArrowUp': next = (index + tabs.length - 1) % tabs.length; break
      case 'ArrowDown': next = (index + 1) % tabs.length; break
      case 'Home': next = 0; break
      case 'End': next = tabs.length - 1; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    const item = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')[next]
    item?.focus({ preventScroll: true })
    item?.scrollIntoView?.({ block: 'nearest' })
  }

  return (
    <>
      <button type="button" ref={triggerRef} className="ds-right-tabs__icon-button work-tabs-trigger"
        title={label} aria-label={label} aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? menuId : undefined} onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          setOpen(true)
        }}>
        <ChevronDown size={16} aria-hidden />
      </button>
      {open && createPortal(
        <div ref={menuRef} id={menuId} role="menu" aria-label={label}
          className="work-tabs-menu ds-no-drag" style={{ ...menuStyle, visibility: positioned ? 'visible' : 'hidden' }}
          onBlur={(event) => {
            if (event.relatedTarget && event.relatedTarget !== triggerRef.current &&
              !event.currentTarget.contains(event.relatedTarget)) dismiss()
          }}>
          <div className="work-tabs-menu__header" aria-hidden>
            <span className="truncate">{label}</span><span>{tabs.length}</span>
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            {tabs.map((id, index) => {
              const title = t(writeRightPanelLabelKey(id))
              const closeLabel = t('rightPanelCloseTab', { title })
              return (
                <div key={id} role="none" className="work-tabs-menu__row"
                  onKeyDown={(event) => navigate(event, index)}>
                  <button type="button" role="menuitemradio" aria-checked={id === activeId}
                    aria-keyshortcuts="Delete" tabIndex={-1} title={title}
                    className="work-tabs-menu__select" onClick={() => {
                      returnToTrigger()
                      onActivate(id)
                    }}>
                    <WriteRightPanelIcon id={id} className="size-[15px] shrink-0" />
                    <span className="min-w-0 flex-1 truncate text-left">{title}</span>
                    {id === activeId && <Check size={15} className="shrink-0" aria-hidden />}
                  </button>
                  <button type="button" role="menuitem" tabIndex={-1} title={closeLabel} aria-label={closeLabel}
                    className="work-tabs-menu__close" onClick={() => onClose(id)}>
                    <X size={14} aria-hidden />
                  </button>
                </div>
              )
            })}
          </div>
        </div>, document.body
      )}
    </>
  )
}
