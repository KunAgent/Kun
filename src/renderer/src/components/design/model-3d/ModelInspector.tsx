import { confirmDialog } from '../../../lib/confirm-dialog'
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Bone, Box, ChevronLeft, ChevronRight, Copy, EyeOff, Folder, Maximize2, MousePointer2, Move, Redo2, Rotate3D, Trash2, Undo2, X } from 'lucide-react'
import { Bone as Joint, DoubleSide, Mesh, MeshBasicMaterial, MeshStandardMaterial } from 'three'
import type { ModelEditorTarget } from '../DesignBoard3dPreview'
import { describe, materials, type Edit } from './model-edits'
import { attachModelTools, type Tool } from './model-tools'
import { ModelSession } from './model-session'
import type { ModelRuntime } from './model-viewer'
import { encodeModel } from './model-output'
import { ModelEditAssistant } from './ModelEditAssistant'

const tools = [
  ['select', 'designModelEditSelect', MousePointer2], ['translate', 'designModelEditPosition', Move],
  ['rotate', 'designModelEditRotation', Rotate3D], ['scale', 'designModelEditScale', Maximize2]
] as const
const vectors = [['position', 'designModelEditPosition'], ['rotation', 'designModelEditRotation'], ['scale', 'designModelEditScale']] as const
const scalars = [['metalness', 'designModelEditMetalness'], ['roughness', 'designModelEditRoughness'], ['opacity', 'designModelEditOpacity']] as const

type Props = {
  runtime: ModelRuntime
  target: ModelEditorTarget
  workspaceRoot: string
  title: string
  busy: boolean
  setBusy: (value: boolean) => void
  close: () => void
}

function NumberField({ label, value, unit, commit }: { label: string; value: number; unit?: boolean; commit: (n: number) => void }) {
  const shown = String(Number(value.toPrecision(6)))
  const [text, setText] = useState<string>()
  return <input type="number" aria-label={label} step={unit ? 0.05 : 'any'} min={unit ? 0 : undefined} max={unit ? 1 : undefined}
    value={text ?? shown} onChange={e => setText(e.target.value)} onKeyDown={e => {
      if (e.key === 'Enter') e.currentTarget.blur()
      if (e.key === 'Escape') { e.stopPropagation(); setText(undefined) }
    }} onBlur={() => {
      if (text && text !== shown) commit(Number(text))
      setText(undefined)
    }} />
}

export default function ModelInspector({ runtime, target, workspaceRoot, title, busy, setBusy, close }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [session] = useState(() => new ModelSession(runtime.root))
  const revision = useSyncExternalStore(session.subscribe, session.revision)
  const { playback } = runtime
  const preview = useSyncExternalStore(playback.subscribe, playback.isActive)
  const [query, setQuery] = useState('')
  const [tool, setTool] = useState<Tool>('select')
  const [bones, setBones] = useState(false)
  const [shading, setShading] = useState<'material' | 'solid' | 'wire'>('material')
  const [page, setPage] = useState(0)
  const partsList = useRef<HTMLDivElement>(null)
  const [assistant, setAssistant] = useState(false)
  const [message, setMessage] = useState('')
  const upload = useRef<HTMLInputElement>(null)
  const controls = useRef<ReturnType<typeof attachModelTools> | null>(null)
  const { info, part, slot } = session
  const { canLeave } = target
  const locked = preview || busy
  useLayoutEffect(() => {
    session.closed = false
    const active = attachModelTools(runtime, session)
    controls.current = active
    return () => {
      controls.current = null
      active.dispose()
      session.dispose()
    }
  }, [runtime, session])
  useLayoutEffect(() => {
    controls.current?.configure(tool, !locked, bones)
  }, [tool, locked, bones])
  useLayoutEffect(() => {
    if (shading === 'material') return
    const mat = shading === 'wire'
      ? new MeshBasicMaterial({ wireframe: true, color: 0x465884, side: DoubleSide })
      : new MeshStandardMaterial({ color: 0xb9bfcc, roughness: 0.87, side: DoubleSide })
    runtime.scene.overrideMaterial = mat
    runtime.requestRender()
    return () => {
      runtime.scene.overrideMaterial = null
      mat.dispose()
      runtime.requestRender()
    }
  }, [shading, runtime])
  useLayoutEffect(() => {
    const check = async (): Promise<boolean> => {
      if (busy) return false
      if (!session.dirty) return true
      const accepted = await confirmDialog(t('designModelEditDiscard'), undefined, t('changesDiscard'))
      return accepted && canLeave.current === check
    }
    canLeave.current = check
    return () => { canLeave.current = null }
  }, [canLeave, busy, session, t])
  useLayoutEffect(() => {
    function key(e: KeyboardEvent) {
      if (locked || !e.target || (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable=true]'))) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) session.redo()
        else session.undo()
      }
    }
    const host = runtime.canvas.closest('[data-model-viewer]')
    host?.addEventListener('keydown', key as EventListener, true)
    return () => host?.removeEventListener('keydown', key as EventListener, true)
  }, [runtime, session, locked])
  const lists = materials(part.object)
  const mat = lists[slot]
  const properties = describe(part, slot)
  const search = query.trim().toLowerCase()
  const matches = search ? info.parts.filter(p => p.name.toLowerCase().includes(search) || String(p.id + 1) === search.replace(/^#/, '')) : info.parts
  const pages = Math.ceil(matches.length / 100)
  const current = Math.max(0, Math.min(page, pages - 1))
  const items = matches.slice(current * 100, (current + 1) * 100)
  const selectedRow = matches.indexOf(part)
  useLayoutEffect(() => {
    if (selectedRow >= 0) setPage(Math.floor(selectedRow / 100))
  }, [part.object, selectedRow])
  useLayoutEffect(() => {
    const list = partsList.current
    if (!list) return
    const active = list.querySelector('button[aria-pressed="true"]')
    if (active) active.scrollIntoView({ block: 'nearest' })
    else list.scrollTop = 0
  }, [part.object, current, query])
  function change(edit: Omit<Edit, 'id'>) {
    setMessage('')
    try { session.apply(edit) } catch { setMessage(t('designModelEditInvalid')) }
  }
  async function output(save: boolean) {
    if (locked || session.closed || playback.active) return
    setBusy(true)
    setMessage('')
    try {
      const { saveDesignModelVersion, exportDesignModelGlb } = await import('../../../design/design-model-save')
      const bytes = await encodeModel(session.root)
      if (session.closed || session.revision() !== revision || playback.active) return
      if (save) {
        await saveDesignModelVersion(workspaceRoot, target.relativePath, bytes, title, target.onSaved)
        setMessage(t('designModelEditSaved'))
      } else if (await exportDesignModelGlb(bytes, title)) setMessage(t('designModelEditExported'))
    } catch (error) {
      setMessage(t('designModelEditFailed') + (error instanceof Error ? ` ${error.message}` : ''))
    } finally { if (!session.closed) setBusy(false) }
  }
  async function uploadTexture(file: File) {
    setBusy(true)
    setMessage('')
    try { await session.texture(file) } catch { setMessage(t('designModelEditTextureError')) }
    finally { if (!session.closed) setBusy(false) }
  }
  return <aside className="model-inspector flex min-h-0 flex-col border-l border-ds-border bg-ds-card text-xs text-ds-ink" aria-label={t('designModelEditOpen')}>
    <header className="flex flex-wrap items-center gap-1 border-b border-ds-border-muted p-2">
      <strong className="mr-auto truncate pl-1">{t('designModelEditOpen')}</strong>
      {session.dirty && <span className="text-[10px] text-ds-muted">{t('designModelEditDirty')}</span>}
      <button type="button" disabled={locked || !session.canUndo} aria-label={t('designModelEditUndo')} title={t('designModelEditUndo')} onClick={() => session.undo()}><Undo2 size={15} /></button>
      <button type="button" disabled={locked || !session.canRedo} aria-label={t('designModelEditRedo')} title={t('designModelEditRedo')} onClick={() => session.redo()}><Redo2 size={15} /></button>
      <button type="button" disabled={busy} aria-label={t('designModelEditClose')} title={t('designModelEditClose')} onClick={close}><X size={15} /></button>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
      <div className="mb-2 text-[11px] text-ds-muted">{t('designModelEditStats', { vertices: info.vertices, faces: info.faces, materials: info.materials })}</div>
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="flex flex-wrap gap-1" role="group" aria-label={t('designModelEditShading')}>
          {([['material', 'designModelEditMaterial'], ['solid', 'designModelEditSolid'], ['wire', 'designModelEditWireframe']] as const).map(([id, label]) =>
            <button key={id} type="button" aria-pressed={shading === id} onClick={() => setShading(id)}>{t(label)}</button>)}
        </div>
        {!!info.bones && <label><input type="checkbox" checked={bones} onChange={e => setBones(e.target.checked)} /> {t('designModelEditBones')} · {info.bones}</label>}
      </div>
      <fieldset disabled={locked} className="grid min-w-0 gap-2">
        <input type="search" placeholder={t('designModelEditSearch')} aria-label={t('designModelEditSearch')} value={query} onChange={e => { setQuery(e.target.value); setPage(0) }} />
        <div ref={partsList} className="model-parts" role="group" aria-label={t('designModelEditParts')}>
          {items.map(p => {
            const Icon = !p.object.visible ? EyeOff : p.object instanceof Joint ? Bone : p.object instanceof Mesh ? Box : Folder
            return <button key={p.object.uuid} type="button" aria-pressed={p === part} onClick={() => session.select(p.id)}
              style={{ paddingLeft: 6 + Math.min(7, p.depth) * 10 }} title={p.name}>
              <Icon size={14} className="shrink-0" /><span className="truncate">{p.name}</span><small className="ml-auto opacity-60">#{p.id + 1}</small>
            </button>
          })}
          {!matches.length && <p className="text-ds-muted">{t('designModelEditNoParts')}</p>}
        </div>
        {pages > 1 && <div className="flex items-center justify-between text-ds-muted">
          <button type="button" disabled={!current} aria-label={t('designModelEditPrev')} onClick={() => setPage(current - 1)}><ChevronLeft size={14} /></button>
          <span>{current * 100 + 1}–{current * 100 + items.length} / {matches.length}</span>
          <button type="button" disabled={current + 1 >= pages} aria-label={t('designModelEditNext')} onClick={() => setPage(current + 1)}><ChevronRight size={14} /></button>
        </div>}
        <strong className="truncate">#{part.id + 1} · {part.name}</strong>
        <div className="flex flex-wrap items-center gap-1">
          <label className="mr-auto"><input type="checkbox" checked={properties.visible} onChange={e => change({ visible: e.target.checked })} /> {t('designModelEditVisible')}</label>
          {session.canCopy && <button type="button" title={t('designModelEditDuplicate')} aria-label={t('designModelEditDuplicate')} onClick={() => {
            try { session.duplicate(); setQuery('') } catch { setMessage(t('designModelEditInvalid')) }
          }}><Copy size={15} /></button>}
          {session.canRemove && <button type="button" title={t('designModelEditRemove')} aria-label={t('designModelEditRemove')} onClick={() => {
            try { session.remove(); setQuery(''); setMessage('') } catch { setMessage(t('designModelEditInvalid')) }
          }}><Trash2 size={15} /></button>}
        </div>
        <div className="flex flex-wrap gap-1 border-y border-ds-border-muted py-1.5">
          <button type="button" aria-pressed={!assistant} onClick={() => setAssistant(false)}>{t('designModelEditTransform')} · {t('designModelEditMaterial')}</button>
          <button type="button" aria-pressed={assistant} onClick={() => setAssistant(true)}>{t('designModelEditAsk')}</button>
        </div>
        <div hidden={!assistant}><ModelEditAssistant session={session} player={playback} /></div>
        {!assistant && <>
          <div className="flex gap-1">{tools.map(([mode, label, Icon]) => <button type="button" className="flex-1" key={mode} aria-pressed={mode === tool} title={t(label)} aria-label={t(label)} onClick={() => setTool(mode)}><Icon size={16} /></button>)}</div>
          {vectors.map(([key, label]) => <div key={key}>
            <div className="mb-1 text-ds-muted">{t(label)}</div>
            <div className="grid grid-cols-3 gap-1">{properties[key].map((value, i) => <label key={`${part.id}-${i}`} className="flex min-w-0 items-center gap-1">
              <span className="text-[10px] text-ds-muted">{'XYZ'[i]}</span>
              <NumberField label={`${t(label)} ${'XYZ'[i]}`} value={value} commit={n => {
                const next = [...properties[key]]
                next[i] = n
                change({ [key]: next })
              }} />
            </label>)}</div>
          </div>)}
          {mat && <>
            <div className="flex items-center justify-between gap-1 border-t border-ds-border-muted pt-2">
              <b>{t('designModelEditMaterial')}</b>
              {lists.length > 1 && <select aria-label={t('designModelEditMaterial')} className="min-w-0 truncate bg-transparent" value={slot} onChange={e => session.select(part.id, Number(e.target.value))}>
                {lists.map((m,i) => <option key={i} value={i}>{m.name || `#${i + 1}`}</option>)}
              </select>}
            </div>
            {properties.color && <label className="flex items-center justify-between gap-2">{t('designModelEditColor')}
              <input type="color" value={properties.color} onChange={e => change({ color: e.target.value })} />
            </label>}
            {scalars.map(([key, label]) => properties[key] !== undefined && <label key={key} className="grid grid-cols-[1fr_5rem] items-center gap-2">
              {t(label)}<NumberField label={t(label)} value={properties[key]} unit commit={n => change({ [key]: n })} />
            </label>)}
            {'map' in mat && part.object instanceof Mesh && part.object.geometry.hasAttribute('uv') && <>
              <input ref={upload} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={e => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void uploadTexture(file)
              }} />
              <button type="button" onClick={() => upload.current?.click()}>{t('designModelEditTexture')}</button>
            </>}
          </>}
        </>}
      </fieldset>
    </div>
    <footer className="grid shrink-0 gap-1 border-t border-ds-border-muted p-2">
      {info.parts.some(p => !p.object.visible) && <p className="text-[11px] text-ds-muted">{t('designModelEditHiddenHint')}</p>}
      <div role="status" className="max-h-16 overflow-auto break-words text-[11px] text-ds-muted">{busy ? t('designModelEditSaving') : preview ? t('designModelEditPlayingHint') : message}</div>
      <div className="flex flex-wrap gap-1">
        <button type="button" className="flex-1" disabled={locked} onClick={() => void output(false)}>{t('designModelEditExport')}</button>
        <button type="button" className="primary flex-1" disabled={locked || !session.dirty} onClick={() => void output(true)}>{t('designModelEditSave')}</button>
      </div>
    </footer>
  </aside>
}
