import '@xterm/xterm/css/xterm.css'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { TERMINAL_DEFAULT_ANSI_COLORS, TERMINAL_PRESET_DARK } from '@shared/app-settings-terminal'
import { terminalBackend } from '../terminal/terminal-backend'
import { fitVisibleTerminal, resizeTerminalSession } from '../terminal/terminal-dimensions'
import { attachTerminalClipboardKeys, TERMINAL_FONT_FAMILY } from '../terminal/terminal-panel-support'
import { terminalSessionIdForWorkspace } from '../terminal/terminal-session'
import { currentTerminalSettings } from '../terminal/terminal-settings'
import { adaptCanvasTerminalMouse } from './canvas-terminal-mouse'

export type CanvasTerminalStatus =
  | { phase: 'starting' | 'ready' }
  | { phase: 'error'; message: string }
  | { phase: 'exited'; code: number | null }

export function openCanvasTerminal(
  host: HTMLElement,
  id: string,
  root: string,
  onTitle: (title: string) => void,
  onStatus: (status: CanvasTerminalStatus) => void
) {
  // A late exit/dispose from a previous attempt must never hit its replacement.
  const sessionId = terminalSessionIdForWorkspace(root, `canvas:${id.slice(0, 128)}:${crypto.randomUUID()}`)
  const backend = terminalBackend({ kind: 'local' })
  const { appearance, behavior } = currentTerminalSettings()
  const term = new Terminal({
    ...appearance,
    fontFamily: [appearance.fontFamily, TERMINAL_FONT_FAMILY].filter(Boolean).join(', '),
    scrollback: behavior.scrollback,
    macOptionIsMeta: behavior.macOptionIsMeta,
    theme: { ...TERMINAL_PRESET_DARK, ...TERMINAL_DEFAULT_ANSI_COLORS, background: '#0b1220' }
  })
  const fit = new FitAddon()
  let active = false
  let closed = false
  let exited = false
  let started = false
  let hasTitle = false
  let grid: { cols: number; rows: number } | undefined
  let frame = 0
  const cleanup: Array<() => void> = []

  function fail(error: unknown): void {
    if (closed || exited) return
    exited = true
    onStatus({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
  }

  function refit(): void {
    if (!active || closed) return
    // FitAddon reads the host's layout size, not its scaled viewport bounds.
    const next = fitVisibleTerminal(host, fit, term)
    if (!next || !grid || exited || (grid.cols === next.cols && grid.rows === next.rows)) return
    grid = next
    void resizeTerminalSession(backend.resize, sessionId, next, fail)
  }

  function scheduleFit(): void {
    if (!active || closed || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      refit()
    })
  }

  function dispose(): void {
    if (closed) return
    closed = true
    cancelAnimationFrame(frame)
    for (const off of cleanup) off()
    term.dispose()
  }

  async function start(): Promise<void> {
    if (closed || !active || started) return
    started = true
    term.loadAddon(fit)
    attachTerminalClipboardKeys(term)
    term.open(host)
    adaptCanvasTerminalMouse(term)
    const observer = new ResizeObserver(scheduleFit)
    observer.observe(host)
    cleanup.push(() => observer.disconnect())
    refit()
    term.onTitleChange((value) => {
      const title = value.trim().slice(0, 128)
      if (!title || closed || exited) return
      hasTitle = true
      onTitle(title)
    })
    term.onData((data) => {
      if (!active || closed || exited || !grid) return
      void backend.write({ sessionId, data }).then(ok => {
        if (!ok) fail('PTY write failed')
      }).catch(fail)
    })
    // Subscribe before create: the main process may flush the prompt or exit
    // while it is still completing launch.
    cleanup.push(backend.onData((event) => {
      if (!closed && !exited && event.sessionId === sessionId) term.write(event.data)
    }))
    cleanup.push(backend.onExit((event) => {
      if (closed || exited || event.sessionId !== sessionId) return
      exited = true
      onStatus({ phase: 'exited', code: event.exitCode })
    }))
    const initial = { cols: term.cols, rows: term.rows }
    // Reloading the renderer skips React cleanup. Release only this window's
    // PTY (including a pending create); mode and folder changes keep it alive.
    const onPageHide = (event: PageTransitionEvent) => { if (!event.persisted) dispose() }
    window.addEventListener('pagehide', onPageHide)
    cleanup.push(() => window.removeEventListener('pagehide', onPageHide))
    cleanup.push(() => { void backend.dispose(sessionId).catch(() => undefined) })
    const result = await backend.create({
      sessionId, cwd: root || undefined, ...initial,
      ...(behavior.shell ? { shell: behavior.shell } : {})
    })
    if (closed || exited) return
    if (!result.ok) return fail('message' in result ? result.message : '')
    grid = initial
    if (!hasTitle && 'shell' in result && result.shell) onTitle(result.shell.split(/[\\/]/).pop() || result.shell)
    onStatus({ phase: 'ready' })
    refit()
  }

  return {
    selection: () => closed ? '' : term.getSelection(),
    setActive(value: boolean) {
      active = value
      if (!active) {
        term.blur()
      } else if (started) {
        scheduleFit()
      } else {
        // Skip React StrictMode's throwaway mount without spawning a shell.
        queueMicrotask(() => { void start().catch(fail) })
      }
    },
    dispose
  }
}
