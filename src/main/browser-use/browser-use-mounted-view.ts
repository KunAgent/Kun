import {
  computeEffectiveZoomFactor,
  type BrowserSessionEntry,
  type BrowserTab
} from './browser-use-manager-support'

export function attachBrowserUseView(entry: BrowserSessionEntry, tab: BrowserTab): void {
  const mount = entry.mount
  if (!mount || mount.window.isDestroyed()) return
  const children = mount.window.contentView.children
  if (!children.includes(tab.view)) mount.window.contentView.addChildView(tab.view)
  tab.view.setBounds(mount.bounds)
  tab.view.setBorderRadius?.(mount.cornerRadius ?? 0)
  if (mount.fitWidth !== undefined || tab.appliedFitWidth !== undefined) {
    const nextZoom = computeEffectiveZoomFactor(tab.userZoomPercent ?? 100, mount)
    const currentZoom = tab.view.webContents.getZoomFactor?.() ?? 1
    if (Math.abs(currentZoom - nextZoom) > 0.001) {
      tab.view.webContents.setZoomFactor?.(nextZoom)
    }
    tab.appliedFitWidth = mount.fitWidth
  }
  tab.view.setVisible(mount.visible && tab.id === entry.activeTabId)
  tab.view.webContents.setIgnoreMenuShortcuts(entry.controlOwner !== 'manual')
}

export function detachBrowserUseView(entry: BrowserSessionEntry, tab: BrowserTab): void {
  tab.view.setVisible(false)
  const window = entry.mount?.window
  if (window && !window.isDestroyed() && window.contentView.children.includes(tab.view)) {
    window.contentView.removeChildView(tab.view)
  }
}
