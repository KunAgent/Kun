import { useEffect, useState } from 'react'
import type { OrcaContext, OrcaUpdate } from '@shared/orca'
import { applyOrcaTheme } from '../lib/orca-theme'

type Props = OrcaContext & { left: () => void; right: () => void; board: () => void }
export function OrcaWorkbench({ root, agent, running, left, right, board }: Props) {
  const [update, setUpdate] = useState<OrcaUpdate>()
  const [error, setError] = useState('')
  useEffect(() => window.kunGui?.onOrcaUpdate?.(setUpdate), [])
  useEffect(() => {
    if (!window.kunGui?.orcaPlugins) return
    let live = true
    void window.kunGui
      .orcaPlugins({ op: 'context', context: { root, agent, running } })
      .then((result) => {
        if (live && result.update) setUpdate(result.update)
      })
      .catch((reason) => {
        if (live) setError(String(reason).slice(0, 160))
      })
    return () => {
      live = false
    }
  }, [root, agent, running])
  const theme = JSON.stringify(update?.theme)
  useEffect(() => {
    if (theme) return applyOrcaTheme(JSON.parse(theme))
  }, [theme])
  useEffect(() => {
    const execute = (event: Event) => {
      const action = (event as CustomEvent).detail
      if (action === 'sidebar.left.toggle') left()
      if (action === 'sidebar.right.toggle') right()
      if (action === 'workspace.openBoard') board()
    }
    window.addEventListener('kun:orca-action', execute)
    return () => window.removeEventListener('kun:orca-action', execute)
  }, [left, right, board])
  if (!update?.status.length && !error) return null
  return (
    <div className="absolute bottom-1 right-3 z-10 flex max-w-[45%] gap-1 overflow-auto rounded bg-ds-main text-xs text-ds-muted">
      {error && (
        <button type="button" onClick={() => setError('')}>
          Orca: {error} ×
        </button>
      )}
      {update?.status.map(({ id, text, command }, i) => (
        <button
          key={`${id}:${i}`}
          type="button"
          title={id}
          disabled={!command}
          onClick={() => {
            if (command)
              void window.kunGui
                .orcaPlugins({ op: 'command', id, action: command })
                .then((result) => {
                  if (result.action) window.dispatchEvent(new CustomEvent('kun:orca-action', { detail: result.action }))
                })
                .catch((reason) => setError(String(reason).slice(0, 160)))
          }}
        >
          <bdi>
            {id} · {text}
          </bdi>
        </button>
      ))}
    </div>
  )
}
