import { useToastStore } from '../toast/toast-store'

let latestCopy = 0

export async function copyTextWithFeedback(text: string, t: (key: string) => string): Promise<void> {
  const request = ++latestCopy
  let copied: boolean
  try {
    await navigator.clipboard.writeText(text)
    copied = true
  } catch {
    copied = false
  }
  if (request !== latestCopy) return
  const { dismiss, publish } = useToastStore.getState()
  const id = 'copy-text'
  dismiss(id)
  publish({
    id,
    tone: copied ? 'success' : 'error',
    title: t(copied ? 'copySuccess' : 'copyFailed'),
    durationMs: copied ? 1800 : 4000
  })
}
