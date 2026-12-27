import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { useAgentDisclosure } from './AgentGroup'

/** Keep the state readable even when the task names no longer fit on one line. */
export function InlineAgentToggle({ disclosure, portraits, labels, status }: {
  disclosure: ReturnType<typeof useAgentDisclosure>
  portraits: ReactNode
  labels: string[]
  status: ReactNode
}) {
  const { i18n } = useTranslation('common')
  const names = new Intl.ListFormat(i18n?.language?.startsWith('zh') ? 'zh' : 'en', { style: 'short' }).format(labels.slice(0, 3))
  return <button type="button" aria-controls={disclosure.id} aria-expanded={disclosure.open} onClick={disclosure.toggle}
    data-inline-agent-toggle className="flex min-h-8 max-w-full items-center gap-2 rounded-md py-1 text-left text-[13px] leading-5 text-ds-muted hover:text-ds-ink focus-visible:outline-accent">
    <span className="inline-flex shrink-0 items-center gap-0.5" aria-hidden="true">
      {portraits}{labels.length > 3 && <span className="text-xs">+{labels.length - 3}</span>}
    </span>
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5" role="status" aria-atomic="true">
      <span className="min-w-0 max-w-full truncate font-medium text-ds-ink" title={names}>{names}</span>
      <span className="min-w-0 tabular-nums [overflow-wrap:anywhere]">{status}</span>
    </span>
    <ChevronDown size={14} aria-hidden className={`shrink-0 transition-transform motion-reduce:transition-none ${disclosure.open ? 'rotate-180' : ''}`} />
  </button>
}
