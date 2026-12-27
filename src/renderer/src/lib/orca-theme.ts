import { colorMap, type OrcaTheme } from '@shared/orca-theme'

import { overrideThemeMode } from './apply-theme'

const listeners = new Set<() => void>()
let current: OrcaTheme = {}
export const getOrcaTheme = () => current
export function subscribeOrcaTheme(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function publish(value: OrcaTheme) {
  current = value
  for (const listener of listeners) listener()
}
export function applyOrcaTheme(theme: OrcaTheme): () => void {
  let restoreMode: (() => void) | undefined
  const sheet = document.createElement('style')
  if (theme.app) {
    const css: string[] = []
    for (const [key, targets] of Object.entries(colorMap)) {
      const value = theme.app.tokens[key]
      if (value && /^#[a-f0-9]{3,8}$/i.test(value)) for (const name of targets) css.push(`${name}:${value}!important;`)
    }
    sheet.textContent = `html:root{${css.join('')}}`
    document.head.append(sheet)
    restoreMode = overrideThemeMode(theme.app.base)
  }
  publish(theme)
  return () => {
    sheet.remove()
    restoreMode?.()
    publish({})
  }
}
