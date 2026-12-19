import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ChevronRight,
  Clipboard,
  Copy,
  FilePlus2,
  FolderOpen,
  Info,
  LogOut,
  Maximize2,
  Menu,
  Minus,
  PictureInPicture2,
  Redo2,
  RotateCcw,
  RotateCw,
  Scissors,
  ScrollText,
  Settings,
  SquareCheck,
  Terminal,
  Undo2,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import kunLogo from '../../../../asset/img/kun.png'
import type { WindowsTitleBarMenuItem, WindowsTitleBarMenuSection } from '../WindowsTitleBar'

type Props = {
  menus: WindowsTitleBarMenuSection[]
  showLogo?: boolean
}

function menuItemIcon(id: string): ReactElement | null {
  const cls = 'h-4 w-4 shrink-0 text-ds-muted'
  switch (id) {
    case 'new-chat': return <FilePlus2 className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'choose-workspace': return <FolderOpen className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'settings': return <Settings className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'quit': return <LogOut className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'undo': return <Undo2 className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'redo': return <Redo2 className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'cut': return <Scissors className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'copy': return <Copy className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'paste': return <Clipboard className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'select-all': return <SquareCheck className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'reload': return <RotateCw className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'zoom-in': return <ZoomIn className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'zoom-out': return <ZoomOut className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'reset-zoom': return <RotateCcw className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'devtools': return <Terminal className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'minimize': return <Minus className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'maximize': return <Maximize2 className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'toggle-mini': return <PictureInPicture2 className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'close': return <X className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'about': return <Info className={cls} strokeWidth={1.7} aria-hidden="true" />
    case 'open-log-dir': return <ScrollText className={cls} strokeWidth={1.7} aria-hidden="true" />
    default: return null
  }
}

type ActionItem = Exclude<WindowsTitleBarMenuItem, { kind: 'separator' }>

function actionableItems(section: WindowsTitleBarMenuSection | undefined): ActionItem[] {
  if (!section) return []
  return section.items.filter((item): item is ActionItem => item.kind !== 'separator')
}

function hasBlockingModalOpen(): boolean {
  if (typeof document === 'undefined') return false
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'))
}

/**
 * Compact cascading application menu for the Windows 52px fused title bar.
 * Opens from the hamburger button or a standalone Alt tap, exposes all 5 top-level
 * groups (File / Edit / View / Window / Help) with flyout submenus, and supports
 * full arrow-key navigation plus step-by-step Escape back to the trigger button.
 */
export function WindowsAppMenu({ menus, showLogo = true }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [open, setOpen] = useState(false)
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null)
  const [submenuOpen, setSubmenuOpen] = useState(false)
  const [activeItemIndex, setActiveItemIndex] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const sectionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const altSoloRef = useRef(false)

  const activeSectionIndex = Math.max(
    0,
    menus.findIndex((section) => section.id === activeSectionId)
  )
  const activeSection = submenuOpen ? menus[activeSectionIndex] : undefined
  const activeItems = actionableItems(activeSection)

  const closeMenu = useCallback((restoreFocus = false): void => {
    setOpen(false)
    setSubmenuOpen(false)
    setActiveSectionId(null)
    setActiveItemIndex(0)
    if (restoreFocus) {
      queueMicrotask(() => triggerRef.current?.focus())
    }
  }, [])

  const openMenuAt = useCallback((sectionIndex = 0, withSubmenu = false): void => {
    const first = menus[sectionIndex] ?? menus[0]
    if (!first) return
    setOpen(true)
    setActiveSectionId(first.id)
    setSubmenuOpen(withSubmenu)
    setActiveItemIndex(0)
    queueMicrotask(() => sectionRefs.current[sectionIndex]?.focus())
  }, [menus])

  // Standalone Alt tap toggles the app menu without interfering with Alt+Tab,
  // Alt+F4, AltGr, IME composition, or modal dialogs.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing) {
        altSoloRef.current = false
        return
      }
      if (event.key === 'Alt' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        if (!event.repeat) altSoloRef.current = true
        return
      }
      altSoloRef.current = false
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key !== 'Alt') return
      const solo = altSoloRef.current
      altSoloRef.current = false
      if (!solo || event.defaultPrevented || hasBlockingModalOpen()) return
      event.preventDefault()
      if (open) closeMenu(true)
      else openMenuAt(0, true)
    }
    const onWindowBlur = (): void => {
      altSoloRef.current = false
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      if (typeof window === 'undefined') return
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [closeMenu, open, openMenuAt])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && rootRef.current?.contains(target)) return
      closeMenu(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [closeMenu, open])

  const focusSection = (index: number): void => {
    const clamped = (index + menus.length) % menus.length
    const target = menus[clamped]
    if (!target) return
    setActiveSectionId(target.id)
    setActiveItemIndex(0)
    queueMicrotask(() => sectionRefs.current[clamped]?.focus())
  }

  const focusSubmenuItem = (index: number, items: ActionItem[]): void => {
    if (items.length === 0) return
    const clamped = (index + items.length) % items.length
    setActiveItemIndex(clamped)
    queueMicrotask(() => itemRefs.current[clamped]?.focus())
  }

  const openSubmenuForSection = (sectionIndex: number, focusFirstItem: boolean): void => {
    const section = menus[sectionIndex]
    if (!section) return
    setActiveSectionId(section.id)
    setSubmenuOpen(true)
    setActiveItemIndex(0)
    if (focusFirstItem) {
      queueMicrotask(() => itemRefs.current[0]?.focus())
    }
  }

  const handleSectionKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusSection(index + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusSection(index - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusSection(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusSection(menus.length - 1)
    } else if (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      openSubmenuForSection(index, true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (submenuOpen) {
        setSubmenuOpen(false)
        sectionRefs.current[index]?.focus()
      } else {
        closeMenu(true)
      }
    }
  }

  const handleSubmenuItemKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    itemIndex: number
  ): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusSubmenuItem(itemIndex + 1, activeItems)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusSubmenuItem(itemIndex - 1, activeItems)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusSubmenuItem(0, activeItems)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusSubmenuItem(activeItems.length - 1, activeItems)
    } else if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setSubmenuOpen(false)
      queueMicrotask(() => sectionRefs.current[activeSectionIndex]?.focus())
    }
  }

  const runMenuAction = (item: ActionItem): void => {
    closeMenu(false)
    void item.onSelect()
  }

  const buttonTooltip = `${t('windowsMenuAriaLabel')} · Alt`

  return (
    <div ref={rootRef} className="ds-win-app-menu ds-no-drag relative flex shrink-0 items-center gap-1.5">
      {showLogo ? (
        <span className="ds-win-brand-mark" aria-hidden="true">
          <img src={kunLogo} alt="" className="h-[18px] w-[18px] object-contain" />
        </span>
      ) : null}
      <button
        ref={triggerRef}
        type="button"
        data-cursor-spotlight-target
        data-win-app-menu-trigger
        className={`ds-win-topbar-btn ${open ? 'is-active' : ''}`}
        aria-label={t('windowsMenuAriaLabel')}
        title={buttonTooltip}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (open) closeMenu(false)
          else openMenuAt(0, true)
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
            if (!open) {
              event.preventDefault()
              openMenuAt(0, true)
            }
          } else if (event.key === 'Escape' && open) {
            event.preventDefault()
            closeMenu(true)
          }
        }}
      >
        <Menu className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
      </button>

      {open ? (
        <div
          className="ds-win-flyout-root"
          data-win-app-menu-popover
          onKeyDown={(event) => {
            if (event.key === 'Tab') closeMenu(false)
          }}
        >
          <div
            className="ds-win-flyout-sheet ds-win-flyout-groups"
            role="menu"
            aria-label={t('windowsMenuAriaLabel')}
          >
            {menus.map((section, index) => {
              const selected = section.id === activeSectionId
              const expanded = selected && submenuOpen
              return (
                <button
                  key={section.id}
                  ref={(node) => {
                    sectionRefs.current[index] = node
                  }}
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  data-menu-section={section.id}
                  data-active={selected ? 'true' : 'false'}
                  className={`ds-win-flyout-row ${selected ? 'is-selected' : ''}`}
                  onMouseEnter={() => {
                    setActiveSectionId(section.id)
                    setSubmenuOpen(true)
                    setActiveItemIndex(0)
                  }}
                  onClick={() => openSubmenuForSection(index, true)}
                  onKeyDown={(event) => handleSectionKeyDown(event, index)}
                >
                  <span className="truncate">{section.label}</span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.8} aria-hidden="true" />
                </button>
              )
            })}
          </div>

          {submenuOpen && activeSection ? (
            <div
              className="ds-win-flyout-sheet ds-win-flyout-submenu"
              role="menu"
              aria-label={activeSection.label}
              data-menu-submenu={activeSection.id}
            >
              {(() => {
                let actionIdx = -1
                return activeSection.items.map((item) => {
                  if (item.kind === 'separator') {
                    return <div key={item.id} className="ds-win-flyout-separator" role="separator" />
                  }
                  actionIdx += 1
                  const currentActionIdx = actionIdx
                  return (
                    <button
                      key={item.id}
                      ref={(node) => {
                        itemRefs.current[currentActionIdx] = node
                      }}
                      type="button"
                      role="menuitem"
                      data-menu-item={item.id}
                      data-active={activeItemIndex === currentActionIdx ? 'true' : 'false'}
                      className="ds-win-flyout-row ds-win-flyout-item"
                      onMouseEnter={() => setActiveItemIndex(currentActionIdx)}
                      onClick={() => runMenuAction(item)}
                      onKeyDown={(event) => handleSubmenuItemKeyDown(event, currentActionIdx)}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        {menuItemIcon(item.id)}
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.shortcut ? (
                        <span className="ds-win-flyout-shortcut">{item.shortcut}</span>
                      ) : null}
                    </button>
                  )
                })
              })()}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
