import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { normalizeDevPreviewUrlInput } from '@shared/dev-preview-url'
import type { DevWebviewTag, WebviewFailLoadEvent, WebviewNavigateEvent, WebviewTitleEvent } from '../dev-browser-types'

export type CanvasBrowserProps = {
  id: string
  root: string
  active: boolean
  url?: string
  managed?: boolean
  onInstance?: (id?: string) => void
  onSplit?: (url: string) => void
  onNavigate: (url: string, title?: string) => void
}

export type BrowserPage = { url: string; title?: string }
export type BrowserTab = {
  initial: boolean
  selected: boolean
  onPage: (page: BrowserPage | null) => void
}
type Failure = { detail?: string; crashed?: boolean }

function address(input: string): string | null {
  // A pasted localhost:5173/path looks like a custom scheme to URL().
  const value = input.trim().replace(/^(localhost:\d{1,5})(?=[/?#])/i, 'http://$1')
  if (/^(javascript|data|file|blob|about|vbscript):/i.test(value)) return null
  return normalizeDevPreviewUrlInput(value)
}

export function useCanvasBrowser({ active, url, onNavigate, root, id, managed, onInstance }: CanvasBrowserProps, tab?: BrowserTab) {
  const selected = tab?.selected ?? true
  const wasSelected = useRef(tab?.initial ?? true)
  const updateTab = useRef(tab?.onPage)
  useLayoutEffect(() => { updateTab.current = tab?.onPage }, [tab?.onPage])
  const [instance, setInstance] = useState<string>()
  const [blocked, setBlocked] = useState(false)
  const report = useRef(onInstance)
  useLayoutEffect(() => { report.current = onInstance }, [onInstance])
  const guest = useRef<DevWebviewTag | null>(null)
  const [location, setLocation] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const draft = editing ?? location
  const [invalid, setInvalid] = useState(false)
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [history, setHistory] = useState({ back: false, forward: false })
  const [mount, setMount] = useState(0)
  // Only seed the guest on creation. Electron updates its own src on redirects,
  // history and in-page navigations; echoing those into JSX would navigate again.
  const [seed, setSeed] = useState<string | null>(null)
  const page = useRef<BrowserPage | null>(null)
  const previousInput = useRef<string | undefined>(undefined)
  const notify = useRef<CanvasBrowserProps['onNavigate'] | null>(null)
  const pending = useRef(false)

  const publish = useCallback((next: BrowserPage) => {
    const current = page.current
    if (current?.url === next.url && current.title === next.title) return
    page.current = next
    updateTab.current?.(next)
    pending.current = !notify.current
    notify.current?.(next.url, next.title)
  }, [])

  const open = useCallback((input: string, fromParent = false) => {
    const target = address(input)
    if (!target) {
      setEditing(input)
      setInvalid(true)
      return
    }
    if (fromParent && page.current?.url === target) return
    setEditing(null)
    setLocation(target)
    setInvalid(false)
    setFailure(null)
    setLoading(true)
    const same = page.current?.url === target
    if (fromParent) {
      page.current = { url: target }
      updateTab.current?.(page.current)
    } else if (!same) publish({ url: target })
    const view = guest.current
    if (!view || failure?.crashed || (managed && new URL(target).origin !== new URL(seed || target).origin)) {
      if (managed) setInstance(undefined)
      setSeed(target)
      setHistory({ back: false, forward: false })
      if (view || managed) setMount(value => value + 1)
      return
    }
    try {
      if (same) view.reloadIgnoringCache()
      else view.setAttribute('src', target)
    } catch {
      // A failed attach cannot be reloaded. Recreate only this guest.
      if (managed) setInstance(undefined)
      setSeed(target)
      setMount(value => value + 1)
    }
  }, [failure?.crashed, managed, publish, seed])

  // A managed session is always a *new* card. Never move existing login
  // cookies to it or fall back to the normal preview if preparation fails.
  useLayoutEffect(() => {
    if (!managed || !seed) return
    let alive = true, current: string | undefined
    const dispose = (value: string) => { void window.kunGui.canvasBrowser({ op: 'dispose', instance: value }).catch(() => undefined) }
    setInstance(undefined); setBlocked(false)
    void (async () => {
      const result = await window.kunGui.canvasBrowser({ op: 'prepare', url: seed, card: id, root })
      if (!result.ok || !result.instance) throw new Error('Not available')
      if (!alive) { dispose(result.instance); return }
      current = result.instance
      setInstance(current); report.current?.(current)
    })().catch(() => { if (alive) { setBlocked(true); setLoading(false) } })
    return () => {
      alive = false
      if (current) { report.current?.(undefined); dispose(current) }
    }
  }, [managed, seed, mount, root, id])

  useLayoutEffect(() => {
    notify.current = active && selected ? onNavigate : null
    if (!selected) { wasSelected.current = false; return }
    // Splitting can focus another window in the same commit. Defer publishing
    // the replacement tab until this card is visible, just like guest events.
    if (!active) return
    const switched = !wasSelected.current
    wasSelected.current = true
    // On selection the card still carries the *previous* tab's URL. Publish our
    // own (including a blank tab) instead of loading that URL into this guest.
    if (switched) {
      previousInput.current = url
      pending.current = false
      onNavigate(page.current?.url ?? '', page.current?.title)
    } else if (previousInput.current !== url) {
      previousInput.current = url
      pending.current = false
      if (url) open(url, true)
      else {
        setSeed(null)
        setEditing(null)
        setLocation('')
        setInvalid(false)
        setLoading(false)
        setFailure(null)
        setHistory({ back: false, forward: false })
        page.current = null
        updateTab.current?.(null)
      }
    }
    if (pending.current && page.current) {
      onNavigate(page.current.url, page.current.title)
      pending.current = false
    }
  }, [active, selected, onNavigate, url, open])

  useLayoutEffect(() => {
    const view = guest.current
    if (!view) return
    function syncHistory(): void {
      try {
        if (view) setHistory({ back: view.canGoBack(), forward: view.canGoForward() })
      } catch { /* Guest is still attaching. */ }
    }
    const navigate: EventListener = event => {
      const { url: raw, isMainFrame } = event as WebviewNavigateEvent & { isMainFrame?: boolean }
      if (isMainFrame === false) return
      const next = /^https?:\/\//i.test(raw) && normalizeDevPreviewUrlInput(raw)
      if (!next) {
        // Never keep a non-preview destination running or use it for retry.
        setSeed(null)
        setLoading(false)
        setHistory({ back: false, forward: false })
        setFailure({ crashed: true })
        return
      }
      const title = event.type === 'did-navigate-in-page' ? page.current?.title : undefined
      publish({ url: next, title })
      setLocation(next)
      setFailure(null)
      syncHistory()
    }
    const title: EventListener = event => {
      const current = page.current
      if (!current) return
      try {
        if (view.getURL() !== current.url) return
      } catch { return }
      publish({ url: current.url, title: (event as WebviewTitleEvent).title.trim().slice(0, 160) || undefined })
    }
    const fail: EventListener = event => {
      const error = event as WebviewFailLoadEvent
      if (!error.isMainFrame || error.errorCode === -3) return // ERR_ABORTED on superseded requests
      const failed = error.validatedURL && /^https?:\/\//i.test(error.validatedURL)
        ? normalizeDevPreviewUrlInput(error.validatedURL) : null
      if (failed) {
        setLocation(failed)
        publish({ url: failed })
      }
      setFailure({ detail: error.errorDescription })
      setLoading(false)
      syncHistory()
    }
    const crash = (): void => {
      setLoading(false)
      setHistory({ back: false, forward: false })
      setFailure({ crashed: true })
    }
    const listeners: Record<string, EventListener> = {
      'did-start-loading': () => setLoading(true),
      'did-stop-loading': () => { setLoading(false); syncHistory() },
      'did-navigate': navigate,
      'did-navigate-in-page': navigate,
      'page-title-updated': title,
      'did-fail-load': fail,
      'render-process-gone': crash,
      destroyed: crash
    }
    for (const [name, fn] of Object.entries(listeners)) view.addEventListener(name, fn)
    return () => {
      for (const [name, fn] of Object.entries(listeners)) view.removeEventListener(name, fn)
    }
  }, [seed, mount, instance, publish])

  const restore = (): void => {
    setEditing(null)
    setInvalid(false)
  }
  const reload = (): void => {
    if (page.current) open(page.current.url)
  }
  const travel = (direction: 'back' | 'forward'): void => {
    restore()
    try {
      if (direction === 'back') guest.current?.goBack()
      else guest.current?.goForward()
    } catch {
      setFailure({ crashed: true })
    }
  }
  return {
    guest, seed, mount, loading, history, failure, invalid, draft, restore, travel, reload, instance, blocked,
    submit: (value = draft) => { if (active && selected) open(value) },
    edit: (value: string) => { setEditing(value); setInvalid(false) }
  }
}
