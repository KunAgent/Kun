import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { ChevronUp, Info, RotateCcw, X } from 'lucide-react'
import { statusDot, type TerminalSessionStatus } from './terminal-dock-model'
import { focusTerminal, redrawTerminal, setTerminalContrast, subscribeTerminalDisplay, terminalDisplay } from './terminal-instance-registry'
import './terminal-status-bar.css'

type Props = {
  id: string
  title: string
  status: TerminalSessionStatus | undefined
  t: (key: string, options?: Record<string, unknown>) => string
}

const modeKeys = { none: 'termDockMono', native: 'termDockNative', custom: 'termDockCustom', contrast: 'termDockContrast' }
const stateKeys = {
  starting: 'termDockStarting', ready: 'termDockReady', running: 'termDockRunningShort', waiting: 'termDockWaiting',
  done: 'termDockDoneShort', failed: 'termDockFailed', exited: 'termDockStopped'
}

function sessionState(status: Props['status']): keyof typeof stateKeys {
  if (!status || status.phase === 'starting') return 'starting'
  const dot = statusDot(status)
  if (status.phase === 'error' || dot === 'failed') return 'failed'
  if (status.phase === 'exited') return 'exited'
  return dot ?? 'ready'
}

export function TerminalStatusBar({ id, title, status, t }: Props): ReactElement {
  const subscribe = useCallback((notify: () => void) => subscribeTerminalDisplay(id, notify), [id])
  const display = useSyncExternalStore(subscribe, () => terminalDisplay(id))
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const state = sessionState(status)
  const mode = display && t(modeKeys[display.mode])
  const app = display?.alternate ? t('termDockFullScreenApp') : ''
  const size = display && `${display.cols} × ${display.rows}`
  const label = [t('termDockDisplay'), t(stateKeys[state]), title, mode, app, size].filter(Boolean).join(' · ')

  useEffect(() => {
    if (!open) return
    panel.current?.focus()
    const outside = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!panel.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setOpen(false)
      trigger.current?.focus()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape)
    }
  }, [open])

  function recover(action: () => void): void {
    action()
    setOpen(false)
    focusTerminal(id)
  }

  return <>
    <div className="kun-term-footer">
      <button ref={trigger} type="button" aria-label={label} title={label} aria-expanded={open} disabled={!display}
        onClick={() => setOpen(!open)}>
        <span className="kun-term-light" data-state={state} />
        <span>{t(stateKeys[state])}</span>·<span className="kun-term-name">{title}</span>
        <span className="kun-term-mode">{mode}{app && ` · ${app}`}</span>
        <span>{size}</span><ChevronUp size={13} aria-hidden />
      </button>
    </div>
    {open && display && (
      <div className="kun-term-recovery" role="dialog" aria-label={t('termDockDisplay')} ref={panel} tabIndex={-1}>
        <Info size={17} aria-hidden />
        <div>
          <strong>{t('termDockDisplayHint', { title })}</strong>
          <p>{t('termDockDisplayHelp')}</p>
          <div className="kun-term-recovery-actions">
            <button type="button" onClick={() => recover(() => redrawTerminal(id))}>
              <RotateCcw size={14} aria-hidden />{t('termDockRedraw')}
            </button>
            <button type="button" onClick={() => recover(() => setTerminalContrast(id, !display.contrast))}>
              {t(display.contrast ? 'termDockRestoreTheme' : 'termDockUseContrast')}
            </button>
          </div>
        </div>
        <button type="button" aria-label={t('termDockCloseShort')} onClick={() => { setOpen(false); trigger.current?.focus() }}>
          <X size={16} aria-hidden />
        </button>
      </div>
    )}
  </>
}
