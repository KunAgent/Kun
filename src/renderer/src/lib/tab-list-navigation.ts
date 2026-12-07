import type { KeyboardEvent } from 'react'

/** Arrow keys stay within one strip and leave adjacent close/add controls alone.
 * Work documents use manual activation because opening one can prompt to save. */
export function focusTabByKey(event: KeyboardEvent<HTMLElement>): HTMLButtonElement | undefined {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  if (!(event.target instanceof HTMLButtonElement)) return
  const list = event.currentTarget
  const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('button[role="tab"]:not(:disabled)'))
    .filter((tab) => tab.closest('[role="tablist"]') === list && !tab.closest('[hidden], [inert], [aria-disabled="true"]'))
  const index = tabs.indexOf(event.target)
  if (index < 0) return
  event.preventDefault()
  event.stopPropagation()
  const step = event.key === 'ArrowRight' ? 1 : -1
  const next = event.key === 'Home' ? tabs[0]
    : event.key === 'End' ? tabs.at(-1) : tabs[(index + step + tabs.length) % tabs.length]
  next?.focus()
  return next
}

export function selectTabByKey(event: KeyboardEvent<HTMLElement>): void {
  const next = focusTabByKey(event)
  if (next && next !== event.target) next.click()
}
