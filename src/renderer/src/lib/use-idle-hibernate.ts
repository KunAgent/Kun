import { useEffect, useState } from 'react'

export const DEFAULT_SURFACE_HIBERNATE_MS = 45_000

/**
 * Transitions an off-screen heavy surface (e.g. embedded `<webview>`, PDF, or
 * spreadsheet canvas) into a hibernated state after it stays hidden for
 * `idleMs`, waking immediately when visible again.
 */
export function useIdleHibernate(
  visible: boolean,
  idleMs = DEFAULT_SURFACE_HIBERNATE_MS
): boolean {
  const [hibernated, setHibernated] = useState(false)

  useEffect(() => {
    if (visible) {
      setHibernated(false)
      return
    }
    if (idleMs <= 0) {
      setHibernated(true)
      return
    }
    const timer = setTimeout(() => {
      setHibernated(true)
    }, idleMs)
    return () => clearTimeout(timer)
  }, [idleMs, visible])

  return visible ? false : hibernated
}
