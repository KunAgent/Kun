import type { ReactElement } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DesktopCommand } from '@shared/kun-gui-api'
import {
  resolveDesktopTitleBarMode,
  usesCustomDesktopTitleBar,
  usesWindowsFusedTitleBar,
  type DesktopTitleBarMode
} from '@shared/desktop-title-bar'
import {
  resolveKeyboardShortcutBindings,
  type KeyboardShortcutBindingsV1,
  type KeyboardShortcutCommandId
} from '@shared/keyboard-shortcuts'
import kunLogo from '../../../asset/img/kun.png'
import { useKeyboardShortcutSettings } from '../lib/keyboard-shortcut-settings'
import { useChatStore } from '../store/chat-store'
import { WindowsAppMenu } from './windows-titlebar/WindowsAppMenu'
import { useWindowsOverlayInset } from './windows-titlebar/use-windows-overlay-inset'

type MenuAction = () => void | Promise<void>
type TitleBarTranslate = (key: string, options?: Record<string, unknown>) => string

export type WindowsTitleBarMenuItem =
  | {
      kind?: 'item'
      id: string
      label: string
      shortcut?: string
      onSelect: MenuAction
    }
  | {
      kind: 'separator'
      id: string
    }

export type WindowsTitleBarMenuSection = {
  id: string
  label: string
  items: WindowsTitleBarMenuItem[]
}

export type WindowsTitleBarActions = {
  createThread: MenuAction
  chooseWorkspace: MenuAction
  openSettings: MenuAction
  runDesktopCommand: (command: DesktopCommand) => void | Promise<void>
  openLogDir: MenuAction
  showAbout: MenuAction
}

type Props = {
  platform?: string
  actions?: Partial<WindowsTitleBarActions>
}

function currentPlatform(): string {
  return typeof window !== 'undefined' ? window.kunGui?.platform ?? 'unknown' : 'unknown'
}

function defaultRunDesktopCommand(command: DesktopCommand): Promise<void> {
  if (typeof window === 'undefined' || typeof window.kunGui?.runDesktopCommand !== 'function') {
    return Promise.resolve()
  }
  return window.kunGui.runDesktopCommand(command)
}

function defaultOpenLogDir(): Promise<void> {
  if (typeof window === 'undefined' || typeof window.kunGui?.openLogDir !== 'function') {
    return Promise.resolve()
  }
  return window.kunGui.openLogDir().then(() => undefined)
}

export function supportsDesktopTitleBar(
  platform: string,
  mode: DesktopTitleBarMode = resolveDesktopTitleBarMode(platform, false)
): boolean {
  return usesCustomDesktopTitleBar(platform, mode)
}

export function buildWindowsTitleBarMenuSections(
  t: TitleBarTranslate,
  actions: WindowsTitleBarActions,
  shortcuts: Required<KeyboardShortcutBindingsV1> = resolveKeyboardShortcutBindings(undefined, currentPlatform())
): WindowsTitleBarMenuSection[] {
  const command = (desktopCommand: DesktopCommand): MenuAction =>
    () => actions.runDesktopCommand(desktopCommand)
  const shortcut = (commandId: KeyboardShortcutCommandId): string | undefined =>
    shortcuts[commandId][0]

  return [
    {
      id: 'file',
      label: t('windowsMenuFile'),
      items: [
        { id: 'new-chat', label: t('windowsMenuNewChat'), shortcut: shortcut('new-chat'), onSelect: actions.createThread },
        { id: 'choose-workspace', label: t('windowsMenuChooseWorkspace'), shortcut: shortcut('choose-workspace'), onSelect: actions.chooseWorkspace },
        { kind: 'separator', id: 'file-1' },
        { id: 'settings', label: t('windowsMenuSettings'), shortcut: shortcut('settings'), onSelect: actions.openSettings },
        { kind: 'separator', id: 'file-2' },
        { id: 'quit', label: t('windowsMenuQuit'), shortcut: shortcut('quit'), onSelect: command('quit') }
      ]
    },
    {
      id: 'edit',
      label: t('windowsMenuEdit'),
      items: [
        { id: 'undo', label: t('windowsMenuUndo'), shortcut: shortcut('undo'), onSelect: command('undo') },
        { id: 'redo', label: t('windowsMenuRedo'), shortcut: shortcut('redo'), onSelect: command('redo') },
        { kind: 'separator', id: 'edit-1' },
        { id: 'cut', label: t('windowsMenuCut'), shortcut: shortcut('cut'), onSelect: command('cut') },
        { id: 'copy', label: t('windowsMenuCopy'), shortcut: shortcut('copy'), onSelect: command('copy') },
        { id: 'paste', label: t('windowsMenuPaste'), shortcut: shortcut('paste'), onSelect: command('paste') },
        { kind: 'separator', id: 'edit-2' },
        { id: 'select-all', label: t('windowsMenuSelectAll'), shortcut: shortcut('select-all'), onSelect: command('selectAll') }
      ]
    },
    {
      id: 'view',
      label: t('windowsMenuView'),
      items: [
        { id: 'reload', label: t('windowsMenuReload'), shortcut: shortcut('reload'), onSelect: command('reload') },
        { kind: 'separator', id: 'view-1' },
        { id: 'zoom-in', label: t('windowsMenuZoomIn'), shortcut: shortcut('zoom-in'), onSelect: command('zoomIn') },
        { id: 'zoom-out', label: t('windowsMenuZoomOut'), shortcut: shortcut('zoom-out'), onSelect: command('zoomOut') },
        { id: 'reset-zoom', label: t('windowsMenuResetZoom'), shortcut: shortcut('reset-zoom'), onSelect: command('resetZoom') },
        { kind: 'separator', id: 'view-2' },
        { id: 'devtools', label: t('windowsMenuDevTools'), shortcut: shortcut('toggle-devtools'), onSelect: command('toggleDevTools') }
      ]
    },
    {
      id: 'window',
      label: t('windowsMenuWindow'),
      items: [
        { id: 'minimize', label: t('windowsMenuMinimize'), onSelect: command('minimize') },
        { id: 'maximize', label: t('windowsMenuToggleMaximize'), onSelect: command('toggleMaximize') },
        { kind: 'separator', id: 'window-1' },
        { id: 'toggle-mini', label: t('windowsMenuToggleMini'), onSelect: command('toggleMini') },
        { kind: 'separator', id: 'window-2' },
        { id: 'close', label: t('windowsMenuClose'), shortcut: shortcut('close'), onSelect: command('close') }
      ]
    },
    {
      id: 'help',
      label: t('windowsMenuHelp'),
      items: [
        { id: 'about', label: t('windowsMenuAbout'), onSelect: actions.showAbout },
        { id: 'open-log-dir', label: t('windowsMenuOpenLogDir'), onSelect: actions.openLogDir }
      ]
    }
  ]
}

/* ---------- SVG window-control icons (10×10 viewBox) ---------- */

function MinimizeIcon(): ReactElement {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M1 5h8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

function MaximizeIcon(): ReactElement {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <rect x="1.5" y="1.5" width="7" height="7" rx="1" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}

function RestoreIcon(): ReactElement {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <rect x="1.5" y="2.5" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.1" />
      <path d="M3.5 2.5V1.8a.8.8 0 0 1 .8-.8h4.4a.8.8 0 0 1 .8.8v4.4a.8.8 0 0 1-.8.8H8" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  )
}

export function MiniPaneIcon({ size = 16 }: { size?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" strokeWidth="1.45" />
      <rect x="8.2" y="8.2" width="4.4" height="3.3" rx="0.7" fill="currentColor" />
    </svg>
  )
}

function CloseIcon(): ReactElement {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

export function useWindowsTitleBarMenus(
  platform?: string,
  actions?: Partial<WindowsTitleBarActions>
): {
  resolvedPlatform: string
  resolvedActions: WindowsTitleBarActions
  menus: WindowsTitleBarMenuSection[]
} {
  const resolvedPlatform = platform ?? currentPlatform()
  const { t } = useTranslation('common')
  const createThread = useChatStore((s) => s.createThread)
  const chooseWorkspace = useChatStore((s) => s.chooseWorkspace)
  const openSettings = useChatStore((s) => s.openSettings)
  const keyboardShortcuts = useKeyboardShortcutSettings()
  const keyboardShortcutBindings = useMemo(
    () => resolveKeyboardShortcutBindings(keyboardShortcuts, resolvedPlatform),
    [keyboardShortcuts, resolvedPlatform]
  )

  const defaultActions = useMemo<WindowsTitleBarActions>(() => ({
    createThread: () => void createThread(),
    chooseWorkspace: () => void chooseWorkspace(),
    openSettings: () => openSettings('general'),
    runDesktopCommand: defaultRunDesktopCommand,
    openLogDir: defaultOpenLogDir,
    showAbout: async () => {
      const version =
        typeof window !== 'undefined' && typeof window.kunGui?.getAppVersion === 'function'
          ? await window.kunGui.getAppVersion().catch(() => '')
          : ''
      const message = t('windowsMenuAboutMessage', {
        version: version || t('windowsMenuUnknownVersion')
      })
      if (typeof window !== 'undefined' && typeof window.kunGui?.alertDialog === 'function') {
        await window.kunGui.alertDialog({ message })
      }
    }
  }), [chooseWorkspace, createThread, openSettings, t])

  const resolvedActions = useMemo<WindowsTitleBarActions>(() => ({
    ...defaultActions,
    ...actions
  }), [actions, defaultActions])

  const menus = useMemo(
    () => buildWindowsTitleBarMenuSections(t, resolvedActions, keyboardShortcutBindings),
    [keyboardShortcutBindings, resolvedActions, t]
  )

  return { resolvedPlatform, resolvedActions, menus }
}

export function WindowsTitleBar({ platform, actions }: Props): ReactElement | null {
  const { t } = useTranslation('common')
  const { resolvedPlatform, resolvedActions, menus } = useWindowsTitleBarMenus(platform, actions)
  const fusedWindows = usesWindowsFusedTitleBar(resolvedPlatform)
  useWindowsOverlayInset(fusedWindows)
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null)
  const [isMaximized, setIsMaximized] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!activeMenuId) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && rootRef.current?.contains(target)) return
      setActiveMenuId(null)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setActiveMenuId(null)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [activeMenuId])

  /* Listen for Electron maximize / unmaximize events via the
     resize event to toggle the maximize/restore icon. */
  useEffect(() => {
    if (typeof window === 'undefined') return
    const checkMaximized = (): void => {
      // Heuristic: in Electron, when the window is maximized via `win.maximize()`,
      // screenX/screenY are 0 (or -8 with shadow compensation on Windows)
      // and outerWidth/outerHeight fill the screen.  This is the most
      // reliable cross-platform signal available from the renderer.
      const isMax =
        window.outerWidth >= window.screen.availWidth &&
        window.outerHeight >= window.screen.availHeight
      setIsMaximized(isMax)
    }
    checkMaximized()
    window.addEventListener('resize', checkMaximized)
    return () => window.removeEventListener('resize', checkMaximized)
  }, [])


  const handleMinimize = useCallback((): void => {
    void resolvedActions.runDesktopCommand('minimize')
  }, [resolvedActions])

  const handleToggleMaximize = useCallback((): void => {
    void resolvedActions.runDesktopCommand('toggleMaximize')
  }, [resolvedActions])

  const handleToggleMini = useCallback((): void => {
    void resolvedActions.runDesktopCommand('toggleMini')
  }, [resolvedActions])

  const handleClose = useCallback((): void => {
    void resolvedActions.runDesktopCommand('close')
  }, [resolvedActions])

  if (!supportsDesktopTitleBar(resolvedPlatform)) return null

  if (fusedWindows) {
    return (
      <div
        ref={rootRef}
        data-cursor-spotlight-target
        data-windows-titlebar-mode="fused"
        className="ds-windows-titlebar ds-windows-titlebar--fused-standalone ds-drag"
      >
        <div className="ds-windows-titlebar-content">
          <WindowsAppMenu menus={menus} />
        </div>
        <div className="ds-win-window-actions ds-no-drag">
          <span aria-hidden="true" className="ds-win-topbar-divider" />
          <button
            type="button"
            data-cursor-spotlight-target
            className="ds-win-topbar-btn"
            aria-label={t('windowsMenuToggleMini')}
            title={t('windowsMenuToggleMini')}
            onClick={handleToggleMini}
          >
            <MiniPaneIcon />
          </button>
        </div>
        <div className="ds-win-caption-spacer" aria-hidden="true" />
      </div>
    )
  }

  const runMenuAction = (item: Exclude<WindowsTitleBarMenuItem, { kind: 'separator' }>): void => {
    setActiveMenuId(null)
    void item.onSelect()
  }

  return (
    <div ref={rootRef} data-cursor-spotlight-target className="ds-windows-titlebar ds-drag">
      <div className="ds-windows-titlebar-content">
        <img src={kunLogo} alt="" aria-hidden="true" className="ds-windows-titlebar-icon" />
        <nav className="ds-windows-menu ds-no-drag" aria-label={t('windowsMenuAriaLabel')}>
          {menus.map((menu) => {
            const open = activeMenuId === menu.id
            return (
              <div key={menu.id} className="ds-windows-menu-slot">
                <button
                  type="button"
                  data-cursor-spotlight-target
                  className={`ds-windows-menu-button ${open ? 'is-open' : ''}`}
                  aria-haspopup="menu"
                  aria-expanded={open}
                  onClick={() => setActiveMenuId(open ? null : menu.id)}
                  onMouseEnter={() => {
                    if (activeMenuId) setActiveMenuId(menu.id)
                  }}
                >
                  {menu.label}
                </button>
                {open ? (
                  <div className="ds-windows-menu-popover" role="menu" aria-label={menu.label}>
                    {menu.items.map((item) => {
                      if (item.kind === 'separator') {
                        return <div key={item.id} className="ds-windows-menu-separator" role="separator" />
                      }
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-cursor-spotlight-target
                          role="menuitem"
                          className="ds-windows-menu-item"
                          onClick={() => runMenuAction(item)}
                        >
                          <span className="truncate">{item.label}</span>
                          {item.shortcut ? <span className="ds-windows-menu-shortcut">{item.shortcut}</span> : null}
                        </button>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            )
          })}
        </nav>
      </div>
      <div className="ds-window-controls ds-no-drag">
        <button
          type="button"
          data-cursor-spotlight-target
          className="ds-window-control-btn"
          aria-label={t('windowsMenuToggleMini')}
          title={t('windowsMenuToggleMini')}
          onClick={handleToggleMini}
        >
          <MiniPaneIcon size={12} />
        </button>
        <button
          type="button"
          data-cursor-spotlight-target
          className="ds-window-control-btn"
          aria-label={t('windowsMenuMinimize')}
          onClick={handleMinimize}
        >
          <MinimizeIcon />
        </button>
        <button
          type="button"
          data-cursor-spotlight-target
          className="ds-window-control-btn"
          aria-label={t('windowsMenuToggleMaximize')}
          onClick={handleToggleMaximize}
        >
          {isMaximized ? <RestoreIcon /> : <MaximizeIcon />}
        </button>
        <button
          type="button"
          data-cursor-spotlight-target
          className="ds-window-control-btn ds-window-control-btn--close"
          aria-label={t('windowsMenuClose')}
          onClick={handleClose}
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  )
}
