import { Bot, type LucideProps } from 'lucide-react'
import { useEffect, useState, type ReactElement } from 'react'
import {
  isLucideCatalogLoaded,
  knownLucideIcon,
  loadLucideIcons,
  type LucideIconComponent
} from './lucide-icon-catalog'

type ResolvedIcon = { name: string; icon: LucideIconComponent | null }

/**
 * Renders a lucide icon by its PascalCase name, falling back to `Bot` for
 * unknown or stale names (e.g. an icon removed in a lucide upgrade, or a row
 * persisted by an older build). Keeps stored strings safe to render blindly.
 *
 * Resolution order is eager subset, then already-loaded barrel, then `Bot`
 * while the lazy lucide chunk arrives, so the full icon barrel stays out of the
 * first-screen bundle without callers having to know the difference.
 */
export function LucideIconByName({
  name,
  ...props
}: { name: string } & LucideProps): ReactElement {
  const [resolved, setResolved] = useState<ResolvedIcon | null>(null)

  useEffect(() => {
    if (isLucideCatalogLoaded() || knownLucideIcon(name)) return
    let active = true
    void loadLucideIcons().then(
      (icons) => {
        // The cleanup below cancels a load started for a previous name, so a slow
        // chunk can never land under a newer name; the render-time name check is
        // the second guard for the same invariant.
        if (!active) return
        setResolved({ name, icon: icons[name] ?? null })
      },
      () => undefined
    )
    return () => {
      active = false
    }
  }, [name])

  const known = knownLucideIcon(name)
  const loaded = resolved?.name === name ? resolved.icon : null
  const Icon = known ?? loaded ?? Bot
  return <Icon {...props} />
}
