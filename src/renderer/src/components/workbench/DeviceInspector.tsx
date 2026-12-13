import { useState } from 'react'
import type { LocalSimulatorApi, LocalSimulatorFrame, MobileNode } from '../../../../shared/local-simulator'

type Props = { frame: LocalSimulatorFrame; inspect: NonNullable<LocalSimulatorApi['inspect']>; viewId: string; zh: boolean; select: (text: string) => void }
const key = (node: MobileNode) => node.identifier || node.label

export function DeviceInspector({ frame, inspect, viewId, zh, select }: Props) {
  const [base, setBase] = useState<string>()
  const [snapshot, setSnapshot] = useState<{ image: string; nodes: MobileNode[] }>()
  const [selected, setSelected] = useState<MobileNode>()
  const [checks, setChecks] = useState<string[]>([])
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  async function read(source: 'tree' | 'ocr', verify = false) {
    setBusy(true); setSelected(undefined); setSnapshot(undefined); setStatus('…')
    try {
      const nodes = await inspect(viewId, source)
      setSnapshot({ nodes, image: frame.image })
      const missing = checks.filter(id => !nodes.some(node => key(node) === id))
      setStatus(!nodes.length ? (zh ? '未识别到控件' : 'No elements') : !verify ? `${nodes.length}` :
        missing.length ? `${zh ? '缺失' : 'Missing'}: ${missing.join(', ')}` : `✓ ${checks.length}/${checks.length}`)
    } catch { setStatus(zh ? '无法读取，请检查依赖或重试' : 'Unavailable. Check dependencies or retry.') }
    finally { setBusy(false) }
  }
  return <details className="sim-inspector"><summary>{zh ? '检查与对比' : 'Inspect'}</summary>
    <button type="button" onClick={() => setBase(base ? undefined : frame.image)}>{base ? (zh ? '清除基线' : 'Clear') : (zh ? '保存基线' : 'Baseline')}</button>
    <button type="button" disabled={busy} onClick={() => void read('tree')}>{zh ? '控件树' : 'Tree'}</button>
    <button type="button" disabled={busy} onClick={() => void read('ocr')}>OCR</button>
    {base && <div className="sim-pair"><img src={base} alt={zh ? '修改前' : 'Before'} /><img src={frame.image} alt={zh ? '当前' : 'Current'} /></div>}
    <div role="status">{status}</div>
    {snapshot && <><div className="sim-pair"><div style={{ position:'relative' }}>
      <img src={snapshot.image} alt={zh ? '检查快照' : 'Snapshot'} />
      {selected && <span style={{ position:'absolute', outline:'2px solid #148aff', left:`${selected.x*100}%`, top:`${selected.y*100}%`, width:`${selected.width*100}%`, height:`${selected.height*100}%` }} />}
    </div><div>{snapshot.nodes.map((n,i) => <button type="button" key={i} aria-pressed={selected === n} onClick={() => { setSelected(n); select(key(n)) }}>{n.role} {key(n)}</button>)}</div></div>
      {selected && <small>{selected.label} · {selected.identifier} · {zh ? '可在项目调试中定位代码' : 'Find code in Project'}</small>}
    </>}
    {selected && key(selected) && <button type="button" onClick={() => setChecks([...new Set([...checks, key(selected)])])}>{zh ? '添加控件断言' : 'Add assertion'}</button>}
    {!!checks.length && <><button type="button" disabled={busy} onClick={() => void read('tree', true)}>{zh ? '回归检查' : 'Verify'} ({checks.length})</button>
      <button type="button" onClick={() => { setChecks([]); setStatus('') }}>{zh ? '清空断言' : 'Reset'}</button></>}
  </details>
}
