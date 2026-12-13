import { useLayoutEffect } from 'react'
import { create } from 'zustand'
import { WRITE_DOCUMENT_PANEL_IDS, type WriteRightPanelId } from '../../write/write-right-panel-state'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { useWriteRightPanel } from './use-write-right-panel'

type Options = ReturnType<typeof useWriteRightPanel> & { onCollapse: () => void }
type Tabs = readonly WriteRightPanelId[]
type Order = { tabs: Tabs; last: WriteRightPanelId }

// Document panels unmount on collapse. Keep only tool IDs for this renderer session.
const useOrders = create<ReadonlyMap<string, Order>>(() => new Map())

function setOrder(root: string, tabs: Tabs, last: WriteRightPanelId): void {
  const orders = new Map(useOrders.getState())
  if (tabs.length) orders.set(root, { tabs, last })
  else orders.delete(root)
  useOrders.setState(orders, true)
}

function useAvailableTabs({ stage, documentTools }: Pick<Options, 'stage' | 'documentTools'>) {
  const root = useWriteWorkspaceStore((state) => state.workspaceRoot)
  const order = useOrders((orders) => orders.get(root))
  const visible = (id: WriteRightPanelId) => id !== 'subagents' && !(stage && id === 'assistant') &&
    (documentTools || !WRITE_DOCUMENT_PANEL_IDS.has(id))
  return { root, order, visible, tabs: order?.tabs.filter(visible) ?? [] }
}

// On stage, collapsing returns to the centered assistant; in a document the
// entire panel unmounts. Neither case should reopen an explicitly closed tab.
export function useWriteRightTabRestore() {
  const panel = useWriteRightPanel()
  const { order, tabs } = useAvailableTabs(panel)
  if (panel.expanded && !(panel.stage && panel.tool === 'assistant')) return null
  if (!order || !tabs.length) return null
  const id = tabs.includes(order.last) ? order.last : tabs[tabs.length - 1]
  return { id, count: tabs.length }
}

export function useWriteRightTabs({ stage, documentTools, tool, expanded, onCollapse }: Options) {
  const { root, order, tabs, visible } = useAvailableTabs({ stage, documentTools })
  const active = expanded && visible(tool) ? tool : null

  // Record selection transitions before paint, not order changes: removing a tab
  // must not itself count as another request to open the current tool.
  useLayoutEffect(() => {
    if (!active) return
    const current = useOrders.getState().get(root)
    if (current?.last === active) return
    const ids = current?.tabs ?? []
    setOrder(root, ids.includes(active) ? ids : [...ids, active], active)
  }, [root, active])

  function onActivate(id: WriteRightPanelId): void {
    if (visible(id)) useWriteWorkspaceStore.getState().openWriteRightPanel(id)
  }

  function onClose(id: WriteRightPanelId): void {
    const index = tabs.indexOf(id)
    if (!order || index < 0) return
    const remaining = order.tabs.filter((item) => item !== id)
    const next = tabs[index + 1] ?? tabs[index - 1]
    setOrder(root, remaining, order.last === id ? next ?? remaining[0] : order.last)
    if (tabs.length === 1) onCollapse()
    else if (id === active) onActivate(next)
  }

  return { tabs, onActivate, onClose }
}
