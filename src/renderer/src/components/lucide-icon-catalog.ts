import { Bot, Compass, Feather, SearchCheck, type LucideProps } from 'lucide-react'
import type { ComponentType } from 'react'

export type LucideIconComponent = ComponentType<LucideProps>

/**
 * Icons the app resolves by stored name while a first screen is on-screen: the
 * built-in Code personas plus the fallback. Keeping them static means the
 * common case paints synchronously; everything else waits for the lazy barrel.
 */
const EAGER_ICONS: Readonly<Record<string, LucideIconComponent>> = {
  Bot,
  Compass,
  Feather,
  SearchCheck
}

let iconsPromise: Promise<Readonly<Record<string, LucideIconComponent>>> | null = null
let iconsSnapshot: Readonly<Record<string, LucideIconComponent>> | null = null

/**
 * Synchronous lookup against the eager subset and, once loaded, the barrel.
 * `null` means the name still needs the chunk, or is unknown to lucide.
 */
export function knownLucideIcon(name: string): LucideIconComponent | null {
  if (Object.prototype.hasOwnProperty.call(EAGER_ICONS, name)) return EAGER_ICONS[name] ?? null
  return iconsSnapshot?.[name] ?? null
}

/** True once the barrel is in memory, so callers never need the chunk. */
export function isLucideCatalogLoaded(): boolean {
  return iconsSnapshot !== null
}

/**
 * Loads the full lucide barrel on demand. Importing it statically pulls all
 * ~1600 icons (~600 KB) into whatever chunk asked for one icon name, so the
 * barrel is only reached for names outside the eager subset.
 */
export function loadLucideIcons(): Promise<Readonly<Record<string, LucideIconComponent>>> {
  iconsPromise ??= import('lucide-react').then(
    (module) => {
      const icons = module.icons as unknown as Readonly<Record<string, LucideIconComponent>>
      iconsSnapshot = icons
      return icons
    },
    (error: unknown) => {
      iconsPromise = null
      throw error
    }
  )
  return iconsPromise
}

/** PascalCase icon names for pickers; forces the barrel load, so load it lazily. */
export async function loadLucideIconNames(): Promise<string[]> {
  return Object.keys(await loadLucideIcons())
}
