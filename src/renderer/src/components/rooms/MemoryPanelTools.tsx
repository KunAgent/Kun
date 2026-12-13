import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Ellipsis } from 'lucide-react'
import { useTranslation } from 'react-i18next'

// The agent details drawer has no workbench tab strip, so keep its tools in the local navigation.
export const MemoryToolsHost = createContext<HTMLElement | null>(null)

export function MemoryPanelTools({ children }: { children: ReactNode }) {
  const { t } = useTranslation('common')
  const host = useContext(MemoryToolsHost)
  const menu = useRef<HTMLDetailsElement>(null)
  const trigger = useRef<HTMLElement>(null)
  useEffect(() => {
    const node = menu.current
    if (!node) return
    const closeOutside = (event: Event) => {
      if (node.open && !node.contains(event.target as Node)) node.open = false
    }
    const doc = node.ownerDocument
    doc.addEventListener('pointerdown', closeOutside, true)
    doc.addEventListener('focusin', closeOutside)
    return () => {
      doc.removeEventListener('pointerdown', closeOutside, true)
      doc.removeEventListener('focusin', closeOutside)
    }
  }, [host])
  const tools = <details ref={menu} className="agent-memory-tools" onKeyDown={(event) => {
    if (event.key !== 'Escape' || !event.currentTarget.open) return
    event.stopPropagation()
    event.currentTarget.open = false
    trigger.current?.focus()
  }}>
    <summary ref={trigger} aria-label={t('memoryPanelTools')} title={t('memoryPanelTools')}>
      <Ellipsis size={17} aria-hidden="true" />
    </summary>
    <div className="memory-tool-list" onClick={() => {
      if (menu.current) menu.current.open = false
      trigger.current?.focus()
    }}>{children}</div>
  </details>
  return host ? createPortal(tools, host) : tools
}
