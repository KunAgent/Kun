import {
  computeEffectiveZoomFactor,
  type BrowserSessionEntry,
  type BrowserTab
} from './browser-use-manager-support'

export function syncBrowserUseViewZoom(
  entry: BrowserSessionEntry,
  tab: BrowserTab,
  force = false
): void {
  const contents = tab.view.webContents
  if (contents.isDestroyed?.()) return
  const mount = entry.mount
  if (mount?.fitWidth === undefined && tab.userZoomPercent === undefined && !entry.zoomManaged) {
    return
  }
  entry.zoomManaged = true
  // Skip transient hidden/collapsed zero-width bounds so HostZoomMap is not
  // temporarily overwritten with 100% scale before the real frame is measured.
  if (mount?.fitWidth !== undefined && mount.bounds.width <= 0) return
  const nextZoom = computeEffectiveZoomFactor(tab.userZoomPercent ?? 100, mount)
  const currentZoom = contents.getZoomFactor?.() ?? 1
  if (force || Math.abs(currentZoom - nextZoom) > 0.001) {
    contents.setZoomFactor?.(nextZoom)
  }
}

export function attachBrowserUseView(entry: BrowserSessionEntry, tab: BrowserTab): void {
  const mount = entry.mount
  if (!mount || mount.window.isDestroyed()) return
  const children = mount.window.contentView.children
  if (!children.includes(tab.view)) mount.window.contentView.addChildView(tab.view)
  const nextVisible = mount.visible && tab.id === entry.activeTabId
  const becomingVisible = nextVisible && tab.view.getVisible?.() === false
  tab.view.setBounds(mount.bounds)
  tab.view.setBorderRadius?.(mount.cornerRadius ?? 0)
  if (tab.id === entry.activeTabId) syncBrowserUseViewZoom(entry, tab, becomingVisible)
  tab.view.setVisible(nextVisible)
  tab.view.webContents.setIgnoreMenuShortcuts(entry.controlOwner !== 'manual')
}

export function detachBrowserUseView(entry: BrowserSessionEntry, tab: BrowserTab): void {
  tab.view.setVisible(false)
  const window = entry.mount?.window
  if (window && !window.isDestroyed() && window.contentView.children.includes(tab.view)) {
    window.contentView.removeChildView(tab.view)
  }
}
