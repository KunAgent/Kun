import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { Gauge, Monitor, Pencil, Plus, X } from 'lucide-react'
import { hasKunAccountSession } from '@shared/kun-account'
import { useChatStore } from '../../store/chat-store'
import { useKunAccount } from '../account/useKunAccount'
import { AccountComputersPanel } from '../remote/AccountComputersPanel'
import { UsageQuotaPanel } from '../workbench/UsageQuotaPanel'
import { spaceLabel, type SpaceAction, type SpaceIndex } from './canvas-spaces'
import './canvas-spaces.css'

type Panel = 'add' | 'rename' | 'quota' | 'devices'
type Props = {
  index: SpaceIndex
  zh: boolean
  update: (action: SpaceAction) => 'duplicate' | 'failed' | undefined
}

export function CanvasSpaces({ index, zh, update }: Props): ReactElement {
  const [panel, open] = useState<Panel>()
  const [name, edit] = useState('')
  const [error, report] = useState('')
  const selected = useRef<HTMLButtonElement>(null)
  const current = index.items.find(item => item.id === index.current)!
  const titles = {
    add: zh ? '新建工作区' : 'Add workspace', rename: zh ? '重命名工作区' : 'Rename workspace',
    quota: zh ? '额度与用量' : 'Quota and usage', devices: zh ? '设备管理' : 'Manage devices'
  }
  const failed = zh ? '无法保存工作区，请检查本地存储。' : 'Could not save workspace. Check local storage.'
  useLayoutEffect(() => {
    selected.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [index])
  function close(): void { open(undefined); report('') }
  function show(value: Panel): void {
    edit(value === 'rename' ? spaceLabel(current, zh) : '')
    report(''); open(value)
  }
  return <>
    <div className="ic-spaces ds-no-drag" onKeyDown={event => event.stopPropagation()}>
      <nav aria-label={zh ? '项目工作区' : 'Project workspaces'}>
        {index.items.map(item => {
          const label = spaceLabel(item, zh)
          const active = item.id === index.current
          return <button key={item.id} ref={active ? selected : undefined} type="button" title={label}
            aria-current={active ? 'page' : undefined} onClick={() => {
              if (!active && update({ type: 'select', id: item.id })) report(failed)
            }}>{label}</button>
        })}
      </nav>
      <button type="button" title={titles.add} aria-label={titles.add} onClick={() => show('add')}><Plus size={16} /></button>
      <button type="button" title={titles.rename} aria-label={titles.rename} onClick={() => show('rename')}><Pencil size={14} /></button>
      <button type="button" title={titles.quota} aria-label={titles.quota} onClick={() => show('quota')}><Gauge size={16} /><span>{zh ? '额度' : 'Quota'}</span></button>
      <button type="button" title={titles.devices} aria-label={titles.devices} onClick={() => show('devices')}><Monitor size={16} /><span>{zh ? '设备' : 'Devices'}</span></button>
    </div>
    {!panel && error && <button className="ic-pick-error" role="alert" onClick={close}>{error} ×</button>}
    {panel && <SpaceDialog title={titles[panel]} close={close} zh={zh}>
      {panel === 'devices' ? <Devices zh={zh} close={close} /> : panel === 'quota' ? <Quota /> :
        <form onSubmit={event => {
          event.preventDefault()
          if (!name.trim()) return
          const result = update(panel === 'add' ? { type: 'add', name } : { type: 'rename', id: current.id, name })
          if (!result) close()
          else report(result === 'duplicate' ? (zh ? '工作区名称已存在。' : 'That workspace name is already in use.') : failed)
        }}>
          <input className="ic-edit" autoFocus maxLength={100} aria-label={zh ? '工作区名称' : 'Workspace name'}
            placeholder={zh ? '工作区名称' : 'Workspace name'} value={name} onFocus={event => event.currentTarget.select()}
            onChange={event => { edit(event.currentTarget.value); report('') }} />
          {error && <p className="text-ds-danger" role="alert">{error}</p>}
          <div className="ic-actions">
            <button type="button" onClick={close}>{zh ? '取消' : 'Cancel'}</button>
            <button type="submit" className="ic-primary" disabled={!name.trim()}>{panel === 'add' ? (zh ? '创建' : 'Create') : (zh ? '保存' : 'Save')}</button>
          </div>
        </form>}
    </SpaceDialog>}
  </>
}

function SpaceDialog({ title, zh, close, children }: {
  title: string; zh: boolean; close: () => void; children: ReactElement
}): ReactElement {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
    return () => dialog.close?.()
  }, [])
  return <dialog className="ic-space-dialog ds-no-drag" aria-label={title} ref={ref}
    onCancel={event => { event.preventDefault(); close() }} onKeyDown={event => event.stopPropagation()}>
    <div className="ic-row"><strong>{title}</strong>
      <button type="button" aria-label={zh ? '关闭' : 'Close'} onClick={close}><X size={16} /></button>
    </div>
    {children}
  </dialog>
}

function Quota(): ReactElement {
  const activeThreadId = useChatStore(state => state.activeThreadId)
  return <div className="ic-space-quota"><UsageQuotaPanel activeThreadId={activeThreadId} /></div>
}

function Devices({ zh, close }: { zh: boolean; close: () => void }): ReactElement {
  const { state } = useKunAccount()
  const api = window.kunGui?.mobileLink?.accountComputers
  const owner = hasKunAccountSession(state) && state.user?.id
  return <div className="ic-space-devices">
    {state.status === 'loading' ? <p role="status">{zh ? '加载中…' : 'Loading…'}</p>
      : !owner ? <p>{zh ? '请先登录账号以管理设备。' : 'Sign in to manage devices.'}</p>
      : !api ? <p>{zh ? '设备管理暂不可用。' : 'Device management is unavailable.'}</p>
      : <AccountComputersPanel key={`${owner}:${zh}`} api={api} zh={zh} onBack={close} />}
  </div>
}
