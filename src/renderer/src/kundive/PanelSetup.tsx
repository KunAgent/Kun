import { useCallback, useEffect, useRef, useState } from 'react'
import { AppWindow, Check, ChevronsUpDown, Cpu, Eye, ListFilter, RefreshCw, ShieldCheck } from 'lucide-react'
import type { KundiveConfig, KundiveMode, KundiveModel, KundivePanelApi, KundivePermissions, KundiveSelection, KundiveTarget, KundiveWindow } from '@shared/kundive'
import type { PanelLabels } from './panel-copy'

export function recipient({ providerId, accountId, model }: KundiveSelection) {
  return [providerId, accountId, model].filter(Boolean).join(' / ')
}
export function targetLabel({ app, title, id }: KundiveTarget & { id?: number }) {
  return [app, title, id && `#${id}`].filter(Boolean).join(' · ')
}
export function ModelPicker({ config, model, select, setup, t }: {
  config: KundiveConfig; model?: KundiveModel; select: (s: KundiveSelection) => void; setup: () => void; t: PanelLabels
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const expanded = !model || open
  const matches = config.models.filter(item => `${item.name} ${recipient(item)}`.toLowerCase().includes(query.trim().toLowerCase()))
  return <div>
    <button className="row" aria-expanded={expanded} onClick={() => { setOpen(!open); setQuery('') }}>
      <Cpu /><span>{t.model}</span><strong>{model?.name || model?.model || t.choose}</strong>
      {model && <small>{model.vision ? t.vision : t.text}</small>}<ChevronsUpDown />
    </button>
    {expanded && <div className="drawer stack" onKeyDown={e => { if (e.key === 'Escape') setOpen(false) }}>
      {!!config.models.length && <>
        <label className="search"><ListFilter /><input type="search" placeholder={t.search} aria-label={t.search}
          value={query} onChange={e => setQuery(e.target.value)} /></label>
        <div className="results setup-models">
          {!matches.length && <p>{t.none}</p>}
          {matches.map(item => {
            const { providerId, accountId, model: id } = item
            return <button key={JSON.stringify([providerId, accountId, id])} aria-pressed={item === model}
              onClick={() => { setOpen(false); setQuery(''); select({ providerId, accountId, model: id }) }}>
              <span>{item.name}<small><bdi>{recipient(item)}</bdi></small></span>{item.vision && <Eye aria-label={t.vision} />}
              {item === model && <Check />}
            </button>
          })}
        </div>
      </>}
      <button className="link" onClick={setup}>{t.providers}</button>
    </div>}
  </div>
}

export function WindowPicker({ api, t, target, choose, disabled, autoList, live }: {
  autoList: boolean; live?: boolean
  api: KundivePanelApi; t: PanelLabels; target?: KundiveWindow; choose: (value?: KundiveWindow) => void; disabled: boolean
}) {
  const [items, setItems] = useState<KundiveWindow[]>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const requested = useRef(false)
  const list = useCallback(async () => {
    requested.current = true
    setItems(undefined)
    setBusy(true)
    setFailed(false)
    try { setItems(live ? await api.windows('live') : await api.windows()) } catch { setFailed(true) } finally { setBusy(false) }
  }, [api, live])
  useEffect(() => {
    if (autoList && !disabled && !target && !requested.current) void list()
  }, [autoList, disabled, target, list])
  return <div>
    <button className="row setup-windows" onClick={() => { choose(undefined); void list() }} disabled={busy || disabled} aria-expanded={!!items}>
      <AppWindow /><span>{t.target}</span><strong>{target ? <bdi>{targetLabel(target)}</bdi> : t.list}</strong>
      {busy ? '…' : <RefreshCw />}
    </button>
    {failed && <p role="alert">{t.failed} · {t.check}</p>}
    {busy && <small role="status">{t.list}…</small>}
    {items && <div className="drawer results setup-candidates">
      {!items.length && <p>{t.empty}</p>}
      {items.map(item => <button key={item.id} onClick={() => { choose(item); setItems(undefined) }}>
        <bdi>{targetLabel(item)}</bdi>
      </button>)}
    </div>}
  </div>
}

export type Scope = { controls: boolean; image: boolean }
export const emptyScope = { controls: false, image: false }
export function permitted(scope: Scope, mode: KundiveMode, model?: KundiveModel, permissions?: KundivePermissions) {
  return !!model && !!permissions && (scope.controls || scope.image)
    && (!scope.controls || permissions.accessibility) && (!scope.image || (model.vision && permissions.screen))
    && (mode !== 'operate' || (scope.controls && permissions.input))
}

export function Permissions({ api, t, windows, permissions, update, mode, model, scope, change }: {
  api: KundivePanelApi; t: PanelLabels; permissions?: KundivePermissions; update: (p?: KundivePermissions) => void
  windows: boolean
  mode: KundiveMode; model?: KundiveModel; scope: Scope; change: (next: Scope) => void
}) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function check(key?: keyof KundivePermissions) {
    setBusy(true)
    setFailed(false)
    update(undefined)
    try { update(await (key ? api.permissions(key) : api.permissions())) } catch { setFailed(true) } finally { setBusy(false) }
  }
  const keys: (keyof KundivePermissions)[] = ['accessibility']
  if (model?.vision) keys.push('screen')
  if (mode === 'operate') keys.push('input')
  return <div className="scope stack">
    <div className="line">
      <strong><ShieldCheck />{t.access}</strong>
      <button className="link" disabled={busy} onClick={() => check()}>{busy ? '…' : permissions ? t.retry : t.check}</button>
    </div>
    {failed && <p role="alert">{t.failed}</p>}
    {permissions && keys.map(key => {
      const granted = permissions[key]
      const option = key === 'accessibility' ? 'controls' : key === 'screen' ? 'image' : undefined
      return <div className="line" key={key}>
        {option ? <label><input type="checkbox" checked={scope[option]} disabled={!granted}
          onChange={e => change({ ...scope, [option]: e.target.checked })} />{t[option]}</label> : t[key]}
        {granted ? <small className="granted"><Check />{option ? t[key] : t.allowed}</small>
          : windows ? <small>{option && `${t[key]} · `}{t.denied}</small>
          : <button className="request" title={t.denied} onClick={() => check(key)}>{t.request} {t[key]}</button>}
      </div>
    })}
    {!model?.vision && model && <small>{t.text} · {t.needs} {t.accessibility}</small>}
    {mode === 'operate' && <small>{t.needs} {t.controls} + {t.input}</small>}
  </div>
}
