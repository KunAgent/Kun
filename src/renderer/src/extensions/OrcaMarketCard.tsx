import type { OrcaListing } from '@shared/orca'
import { Boxes, Moon, Palette, Puzzle, SquareTerminal } from 'lucide-react'
import { boundedPlainText } from './safe-text'
import './orca-market.css'

type Copy = (zh: string, en: string) => string
export const categories = [
  { zh: '主题', en: 'Themes', icon: Moon, kinds: ['themes'] },
  { zh: '图标', en: 'Icons', icon: Boxes, kinds: ['iconThemes'] },
  { zh: '终端', en: 'Terminal', icon: SquareTerminal, kinds: ['terminalThemes', 'terminalProfiles'] },
  {
    zh: '工具',
    en: 'Tools',
    icon: Puzzle,
    kinds: ['commands', 'panels', 'customEditors', 'settings', 'statusBarItems']
  },
  { zh: '其他', en: 'Other', icon: Palette, kinds: [] }
]
export function categoryOf(item: OrcaListing) {
  return categories.find((c) => c.kinds.some((k) => item.kinds.includes(k))) ?? categories[categories.length - 1]
}
export function OrcaMarketCard({
  item,
  installed,
  busy,
  copy,
  origin,
  execution,
  open,
  install
}: {
  item: OrcaListing
  installed: boolean
  busy: boolean
  copy: Copy
  origin: string
  execution: string
  open: () => void
  install: () => void
}) {
  const category = categoryOf(item)
  const Icon = category.icon
  const name = boundedPlainText(item.name, 200) || item.id
  return (
    <article className="om-card border-ds-border bg-ds-card">
      <div className="flex min-w-0 items-center gap-2">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" title={name} onClick={open}>
          <span className="om-icon" data-kind={category.en}>
            <Icon size={19} aria-hidden />
          </span>
          <span className="min-w-0">
            <b className="block truncate text-[13px] font-semibold text-ds-ink">{name}</b>
            <span className="block truncate text-[11px]">
              {origin} · {copy(category.zh, category.en)} · v{boundedPlainText(item.version, 80)}
            </span>
          </span>
        </button>
        <button type="button" className="om-cta" disabled={installed || busy || item.blocked} onClick={install}>
          {installed ? copy('已安装', 'Installed') : copy('安装', 'Install')}
        </button>
      </div>
      {item.description && <p className="om-desc line-clamp-2">{boundedPlainText(item.description, 300)}</p>}
      <button
        type="button"
        onClick={open}
        className="om-meta text-left"
        aria-label={`${copy('详情', 'Details')}: ${name}`}
      >
        <span
          className={item.blocked || item.execution === 'trusted-worker' ? 'text-amber-700 dark:text-amber-300' : ''}
        >
          {item.blocked ? copy('已阻止', 'Blocked') + ' · ' : ''}
          {execution}
        </span>
        <span className="om-more">{copy('详情', 'Details')} ›</span>
      </button>
    </article>
  )
}
