import { useId, useLayoutEffect, useState, type ReactElement, type ReactNode } from 'react'
import { KubaiFocus, KubaiAppWindow, KubaiGitBranch } from '../icons/kubai-main-icons'
import { SidebarSectionHeader } from '../sidebar/SidebarPrimitives'
import { BUILTIN_RIGHT_PANEL_IDS as ids, type RightPanelContributionId } from '../../extensions/contribution-ids'
import { CodeRightPanelTabs, codeRightTabDomIds } from '../workbench/CodeRightPanelTabs'
import { closeCodeRightTab, emptyCodeRightTabsState, openCodeRightTab } from '../workbench/code-right-tabs-state'
import { RailCollapseButton, useRailCollapseStore } from '../workbench/rail-collapse'
import { WorkbenchSideRailSurface, WorkbenchSideRailTop, WorkbenchSideRailDivider, sideRailButtonClass } from '../workbench/WorkbenchSideRail'
import { RIGHT_PANEL_DEFAULT, RIGHT_PANEL_WIDTH_KEY, RAIL_WIDTH, readStoredWidth, persistWidth } from '../workbench-layout-storage'
import { WorkbenchRightSidebar } from '../workbench/WorkbenchRightSidebar'
import { useLeftSidebarResize } from '../use-left-sidebar-resize'
import { bodyZoom } from '../../lib/body-zoom'
import { cardName, kindName, WindowList } from './canvas-controls'
import { clamp, inkId, type Board } from './canvas-model'
import { useConnections } from './canvas-connections'

const widthKey = 'kun.layout.canvasRightWidth'
const windowsId = ids.appSurface
const linksId = ids.graph
const tools = [
  { id: windowsId, icon: KubaiAppWindow, zh: '窗口', en: 'Windows' },
  { id: linksId, icon: KubaiGitBranch, zh: '关联', en: 'Links' }
]

export function useInspector(active: boolean, left: number, populated: boolean) {
  const [available, setAvailable] = useState(0)
  const collapsed = useRailCollapseStore(state => state.collapsed)
  const [tabs, setTabs] = useState(() => openCodeRightTab(emptyCodeRightTabsState(), windowsId))
  const [preferred, resize] = useState(() => readStoredWidth(widthKey, readStoredWidth(RIGHT_PANEL_WIDTH_KEY, RIGHT_PANEL_DEFAULT)))
  const [open, setOpen] = useState<boolean>()
  const [drawer, setDrawer] = useState(false)
  useLayoutEffect(() => {
    if (!active) return
    const measure = () => setAvailable(document.body.clientWidth - left - 20)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(document.body)
    return () => observer.disconnect()
  }, [left, active])
  const maximum = Math.min(760, available - (collapsed ? 0 : RAIL_WIDTH) - 560)
  const overlay = maximum < 280
  const visible = overlay ? drawer : open ?? populated
  const toggle = overlay ? setDrawer : setOpen
  useLayoutEffect(() => { if (!overlay || !active) setDrawer(false) }, [overlay, active])
  const width = overlay ? Math.min(preferred, Math.max(240, available - 36)) : clamp(preferred, 280, maximum)
  // Reuse the workbench pointer capture and cleanup, mirroring the drag axis.
  const begin = useLeftSidebarResize(0, dx => {
    const next = Math.round(clamp(width - dx / bodyZoom(), 280, maximum))
    resize(next)
    persistWidth(widthKey, next)
  })
  function activate(id: RightPanelContributionId) {
    setTabs(prev => openCodeRightTab(prev, id))
    toggle(true)
  }
  function closeTab(id: RightPanelContributionId) {
    const next = closeCodeRightTab(tabs, id)
    if (next.activeId) setTabs(next)
    else toggle(false)
  }
  return { width, visible, overlay, begin, toggle, tabs, activate, closeTab, collapsed }
}

type Inspector = ReturnType<typeof useInspector>
export function CanvasToolRail({ panel, zh }: { panel: Inspector; zh: boolean }) {
  if (panel.collapsed) return null
  return <div className="kun-rail-slot">
    <WorkbenchSideRailSurface role="navigation" aria-label={zh ? '画布工具' : 'Canvas tools'}>
      <WorkbenchSideRailTop><RailCollapseButton /></WorkbenchSideRailTop>
      <WorkbenchSideRailDivider />
      {tools.map(({ id, icon: Icon, zh: cn, en }) => {
        const pressed = panel.visible && panel.tabs.activeId === id
        const label = zh ? cn : en
        return <button key={id} className={sideRailButtonClass(pressed)} aria-pressed={pressed}
          aria-label={label} data-tooltip={label} onClick={() => pressed ? panel.toggle(false) : panel.activate(id)}>
          <Icon strokeWidth={1.8} />
        </button>
      })}
    </WorkbenchSideRailSurface>
  </div>
}

type Props = {
  board: Board; zh: boolean; selected?: string; map: ReactNode; panel: ReturnType<typeof useInspector>
  locate: (id: string) => void; focus: (id: string) => void
}
export function CanvasInspector({ board, zh, selected, map, panel, locate, focus }: Props): ReactElement {
  const prefix = useId()
  const links = panel.tabs.activeId === linksId
  const titles = Object.fromEntries(tools.map(t => [t.id, zh ? t.zh : t.en]))
  const { tabId, panelId } = codeRightTabDomIds(prefix, panel.tabs.activeId ?? windowsId)
  const { edit } = useConnections()
  const current = board.cards.find(c => c.id === selected)
  const currentTitle = current && (current.name || current.title || current.path || current.url || kindName(current.kind, zh))
  const label = (id: string) => {
    const c = board.cards.find(item => item.id === id)
    return c ? cardName(c, zh, board.cards) : id === inkId ? (zh ? '画布标注' : 'Drawing') : (zh ? '来源已移除' : 'Removed source')
  }
  const close = () => panel.toggle(false)
  const dismiss = () => { if (panel.overlay) close() }
  return <>
    {panel.overlay && <button className="ic-inspector-shade" aria-label={zh ? '关闭面板' : 'Close panel'} onClick={close} />}
    <WorkbenchRightSidebar visible width={panel.width} className={`ic-rail ic-inspector${panel.overlay ? ' ic-floating' : ''}`}
      dividerProps={{ onPointerDown: panel.begin, style: panel.overlay ? { display: 'none' } : undefined, 'data-ic-resize': true }}
      header={<CodeRightPanelTabs state={panel.tabs} domIdPrefix={prefix} titles={titles}
        sideConversationCount={0} sideConversationRunningCount={0} extensionItems={[]}
        onActivate={panel.activate} onClose={panel.closeTab} onCollapse={close} />}>
      <div className="ic-inspector-body" role="tabpanel" id={panelId} aria-labelledby={tabId}>
        <div className="ic-side">
          {links ? <>
            <SidebarSectionHeader compact label={`${zh ? '会话附件' : 'Session attachments'} · ${board.links.length}`} />
            {!board.links.length && <p className="ic-no-windows">{zh ? '点击窗口标题栏的链条，连接到会话。' : 'Use the link icon on a window to attach it to a session.'}</p>}
            {board.links.map(link => <button className="ic-relation" key={link.id} onClick={() => { dismiss(); edit?.(link) }}>
              <span>{label(link.from)}</span><span>→ {label(link.to)}</span>
              <small>{link.paused ? (zh ? '待重连' : 'Reconnect') : link.mode === 'follow' ? (zh ? '持续关联' : 'Linked')
                : link.mode === 'operate' ? (zh ? '待授权' : 'Not granted') : (zh ? '快照' : 'Snapshot')}</small>
            </button>)}
            {board.links.length > 0 && <p className="ic-no-windows">{zh
              ? '关联只共享已确认的内容。操作网页需要单独授权。'
              : 'Links share only confirmed content. Browser control requires separate approval.'}</p>}
          </> : <>
            <SidebarSectionHeader compact label={`${zh ? '当前画布' : 'This canvas'} · ${board.cards.length}`} />
            <WindowList cards={board.cards} selected={selected} locate={id => { dismiss(); locate(id) }} />
            {!board.cards.length && <p className="ic-no-windows">{zh ? '添加窗口后，可在这里快速定位。' : 'Add a window to find it here.'}</p>}
            {current && <div className="ic-selection">
              <small>{zh ? '当前选择' : 'Selected window'}</small>
              <strong title={currentTitle}>{currentTitle}</strong>
              <small>{kindName(current.kind, zh)} · {Math.round(current.width)} × {Math.round(current.height)}</small>
              <button onClick={() => { dismiss(); focus(current.id) }}><KubaiFocus />{zh ? '聚焦窗口' : 'Focus window'}</button>
            </div>}
          </>}
        </div>
        {map}
      </div>
    </WorkbenchRightSidebar>
  </>
}
