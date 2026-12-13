import { useState } from 'react'
import type { ImControl, ImOptions, ImPolicy } from '@shared/personal-im-commands'

export function ImCommandSettings({ roomId, cardId, connectionId, zh, initialWorkflow = '' }: {
  roomId: string; cardId: string; connectionId: string; zh: boolean; initialWorkflow?: string
}) {
  const [data, setData] = useState<ImOptions>()
  const [workflowId, select] = useState(initialWorkflow)
  const [command, setCommand] = useState('')
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, tell] = useState('')
  const t = (cn: string, en: string) => zh ? cn : en
  const request = async (action: ImControl['action'], ref?: ImOptions['citations'][number]) => {
    setBusy(true); tell('')
    try {
      const result = await window.kunGui?.personalAgentIm({ roomId, cardId, connectionId, action,
        ...(action === 'configure' ? { policy: data?.policy } : action === 'simulate' ? { workflowId, input } : ref ? { nodeId: ref.nodeId, mountId: ref.mountId } : {}) })
      if (result?.status !== 'options') throw new Error()
      if (action === 'simulate' || action === 'citation') tell(result.preview ?? '')
      else { setData(result); if (action === 'configure') tell(t('已保存', 'Saved')) }
    } catch { tell(action === 'citation' ? t('引用已变更或授权失效，请重新查询。', 'Source changed or access expired. Query again.') : t('未完成。检查连接、授权、命令冲突和流程版本后重试。', 'Check the connection, authorization, command conflicts and workflow version.')) }
    finally { setBusy(false) }
  }
  const policy = data?.policy
  const change = (patch: Partial<ImPolicy>) => {
    if (data) setData({ ...data, policy: { ...data.policy, ...patch } })
    tell('')
  }
  const workflow = data?.workflows.find(w => w.id === workflowId)
  return <details onToggle={e => { if (e.currentTarget.open && !data) void request('options') }}>
    <summary>{t('资料与引用 · 工作流命令', 'Sources & citations · Workflow commands')}</summary>
    <button type="button" disabled={busy} onClick={() => void request('options')}>{t('刷新记录与授权（丢弃未保存修改）', 'Refresh records and permissions (discard edits)')}</button>
    {data && policy && <fieldset disabled={busy} style={{ minWidth: 0, display: 'grid', gap: 8, overflowWrap: 'anywhere' }}>
      <legend>{t('先为会话选择资料，再允许此连接读取', 'Select sources for this chat, then grant this connection access')}</legend>
      <small>{t('移除会撤销此会话所有连接对该库的访问，不删除文档。用法：/资料 问题', 'Removing a source revokes it for every connection here, without deleting files. Use /资料 question')}</small>
      <label><input type="checkbox" checked={!!policy.knowledge} onChange={e => change({ knowledge: e.target.checked })} /> {t('启用此连接的资料查询', 'Enable source queries here')}</label>
      {data.libraries.map(l => <div key={l.id}>
        <label><input type="checkbox" checked={policy.selected.includes(l.id)} onChange={e => change(e.target.checked ? { selected: [...policy.selected, l.id] } :
          { selected: policy.selected.filter(v => v !== l.id), allowed: policy.allowed.filter(v => v !== l.id) })} /> {l.title} · {l.status}</label>
        {l.indexedAt && <small> · {t('索引时间', 'Indexed')} {new Date(l.indexedAt).toLocaleString()}</small>}
        {!!l.unreadable && <small> · {t('不可读', 'Unreadable')}: {l.unreadable}</small>}
        {policy.selected.includes(l.id) && <label> <input type="checkbox" checked={policy.allowed.includes(l.id)} onChange={e => change({ allowed: e.target.checked ? [...policy.allowed, l.id] : policy.allowed.filter(v => v !== l.id) })} /> {t('允许此连接', 'Allow here')}</label>}
      </div>)}
      {policy.knowledge && data.citations.filter(ref => policy.allowed.includes(ref.mountId)).map(ref =>
        <button type="button" key={JSON.stringify([ref.mountId, ref.nodeId, ref.location])} onClick={() => void request('citation', ref)}>
          {t('复核引用', 'Review citation')} · {ref.title} · {ref.location}
        </button>)}
      {!data.libraries.length && <small>{t('暂无可用的 Work 资料库', 'No Work libraries available')}</small>}
      <button type="button" onClick={() => change({ selected: [], allowed: [] })}>{t('移除全部资料', 'Remove all sources')}</button>
      <label><input type="checkbox" checked={policy.commands} onChange={e => change({ commands: e.target.checked })} /> {t('启用此连接的工作流命令', 'Enable workflow commands here')}</label>
      {policy.bindings.map(b => <div key={b.command}>{b.command} → {data.workflows.find(w => w.id === b.id && w.digest === b.digest)?.name ?? t('需重新授权', 'Review required')} · {b.id}
        <button type="button" onClick={() => change({ bindings: policy.bindings.filter(item => item !== b) })}>{t('移除', 'Remove')}</button></div>)}
      <select aria-label={t('工作流', 'Workflow')} value={workflowId} onChange={e => select(e.target.value)} style={{ maxWidth: '100%' }}>
        <option value="">{t('选择已启用的纯文本流程', 'Choose an enabled text workflow')}</option>
        {data.workflows.map(w => <option key={w.id} value={w.id}>{w.name} · {w.id}</option>)}
      </select>
      <label>{t('命令', 'Command')} <input placeholder="/周报" value={command} onChange={e => setCommand(e.target.value)} /></label>
      <label>{t('模拟输入', 'Test input')} <input placeholder={t('本周进度', 'Weekly progress')} value={input} onChange={e => setInput(e.target.value)} /></label>
      <button type="button" disabled={!workflow} onClick={() => void request('simulate')}>{t('仅模拟', 'Preview only')}</button>
      <button type="button" disabled={!workflow || !command.startsWith('/') || policy.bindings.some(b => b.command === command)} onClick={() => {
        if (workflow) { change({ bindings: [...policy.bindings, { id: workflow.id, digest: workflow.digest, command }] }); setCommand('') }
      }}>{t('添加绑定', 'Add binding')}</button>
      <button type="button" onClick={() => void request('configure')}>{t('保存授权', 'Save permissions')}</button>
      {data.pending > 0 && <small>{t('待核对，不会自动重发', 'Pending review; no automatic retries')}: {data.pending}</small>}
      {data.runs.map(run => <small key={run.id}>{t('运行记录', 'Run')} · {run.id} · {run.status}</small>)}
    </fieldset>}
    <div role="status" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{busy ? '…' : notice}</div>
  </details>
}

export function WorkflowImBinding({ workflowId, zh }: { workflowId: string; zh: boolean }) {
  const [targets, setTargets] = useState<Extract<import('@shared/personal-agent-im').PersonalAgentImResult, { status: 'targets' }>['targets']>()
  const [id, select] = useState('')
  const target = targets?.find(item => item.connectionId === id)
  return <details onToggle={e => {
    if (!e.currentTarget.open) return
    void window.kunGui?.personalAgentIm({ action: 'targets' }).then(result => setTargets(result.status === 'targets' ? result.targets : [])).catch(() => setTargets([]))
  }}>
    <summary>{zh ? '绑定到小 Kun' : 'Bind to Kun'}</summary>
    {targets?.length ? <select aria-label={zh ? '选择手机连接' : 'Phone connection'} value={id} onChange={e => select(e.target.value)} style={{ maxWidth: '100%' }}>
      <option value="">{zh ? '选择已验证连接' : 'Choose verified connection'}</option>
      {targets.map(item => <option key={item.connectionId} value={item.connectionId}>{item.provider} · {item.roomId} · {item.connectionId.slice(-8)}</option>)}
    </select> : <small>{zh ? '请先在私人会话中连接手机。' : 'Connect your phone in a private chat first.'}</small>}
    {target && <ImCommandSettings key={id} {...target} zh={zh} initialWorkflow={workflowId} />}
  </details>
}
