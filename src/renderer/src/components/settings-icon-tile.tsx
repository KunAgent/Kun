import type { ReactElement } from 'react'
import type { LucideIcon } from 'lucide-react'

/** Decorative icon-tile hues. Each one resolves to a theme token in settings-chrome.css. */
export type SettingsIconTone =
  | 'slate'
  | 'blue'
  | 'teal'
  | 'green'
  | 'amber'
  | 'orange'
  | 'red'
  | 'pink'
  | 'violet'

/**
 * Decorative tile for feature cards and provider workspaces.
 */
export function SettingsIconTile({
  icon: Icon,
  tone,
  size = 'sm',
  active = false,
  className = ''
}: {
  icon: LucideIcon
  tone: SettingsIconTone
  size?: 'sm' | 'md'
  active?: boolean
  className?: string
}): ReactElement {
  return (
    <span
      aria-hidden="true"
      data-tone={tone}
      data-active={active ? 'true' : undefined}
      className={`ds-settings-icon-tile ds-settings-icon-tile--${size} ${className}`.trim()}
    >
      <Icon className="ds-settings-icon-tile-glyph" strokeWidth={size === 'sm' ? 2 : 1.8} />
    </span>
  )
}
