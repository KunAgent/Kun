import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { openCanvasTerminal, type CanvasTerminalStatus } from './canvas-terminal-session'
import type { Selection } from './canvas-evidence'
import './canvas-terminal.css'

type CanvasTerminalProps = {
  id: string
  root: string
  active: boolean
  onTitle: (title: string) => void
  selection?: React.RefObject<(() => Selection) | null>
}

export function CanvasTerminal({ id, root, active, onTitle, selection }: CanvasTerminalProps): ReactElement {
  const { i18n } = useTranslation('common')
  const zh = i18n.language?.startsWith('zh')
  const host = useRef<HTMLDivElement>(null)
  const session = useRef<ReturnType<typeof openCanvasTerminal> | null>(null)
  const title = useRef(onTitle)
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState<CanvasTerminalStatus>({ phase: 'starting' })

  useLayoutEffect(() => { title.current = onTitle }, [onTitle])
  useLayoutEffect(() => {
    if (!host.current) return
    setStatus({ phase: 'starting' })
    try {
      session.current = openCanvasTerminal(host.current, id, root, value => title.current(value), setStatus)
      const process = crypto.randomUUID()
      const read = session.current.selection
      if (selection) selection.current = () => ({ process, selection: read() })
    } catch (error) {
      setStatus({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
    }
    return () => {
      if (selection) selection.current = null
      session.current?.dispose()
      session.current = null
    }
  }, [id, root, attempt, selection])

  useLayoutEffect(() => {
    session.current?.setActive(active)
  }, [active, id, root, attempt])

  return (
    <div className="canvas-terminal" inert={!active} aria-hidden={!active}
      onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>
      <div className="canvas-terminal-host" ref={host} aria-busy={status.phase === 'starting'} />
      {status.phase === 'starting' && <div className="canvas-terminal-status" role="status">
        {zh ? '正在启动终端…' : 'Starting terminal…'}
      </div>}
      {(status.phase === 'exited' || status.phase === 'error') && (
        <div className="canvas-terminal-status" role={status.phase === 'error' ? 'alert' : 'status'}>
          {status.phase === 'error' ? (
            <span title={status.message}>{zh ? '终端出错' : 'Terminal error'}{status.message && `: ${status.message}`}</span>
          ) : (
            <span>{zh ? '终端已退出' : 'Terminal exited'}{status.code !== null && ` (${status.code})`}</span>
          )}
          <button type="button" disabled={!active} onClick={() => setAttempt(value => value + 1)}>
            {zh ? '重试' : 'Retry'}
          </button>
        </div>
      )}
    </div>
  )
}
