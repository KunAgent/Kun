import { confirmDialog } from '../../../lib/confirm-dialog'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { clearWorkHistory, snapshotWorkText, workHistory, type WorkSnapshot } from '../../../write/work-local-history'
import { useWriteWorkspaceStore } from '../../../write/write-workspace-store'
import { markdown } from './project-index'

export function WorkHistory({ root, path, close }: { root: string; path: string | null; close: () => void }): ReactElement {
  const zh = useTranslation().i18n.language?.startsWith('zh')
  const [rows, setRows] = useState<WorkSnapshot[]>()
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const mounted = useRef(false)
  const [failed, setFailed] = useState(false)
  const current = useWriteWorkspaceStore((s) => s.fileContent)
  const epoch = useWriteWorkspaceStore((s) => s.documentEpoch)
  const unavailable = useWriteWorkspaceStore((s) => s.fileLoading || s.fileTruncated || !!s.fileError || s.reviewActive || !!s.pendingAgentReview || s.saveStatus === 'saving')
  useEffect(() => {
    if (!path || !markdown.test(path)) return
    mounted.current = true
    let live = true
    void workHistory(root, path).then((data) => { if (live) setRows(data) }, () => { if (live) setFailed(true) })
    return () => { mounted.current = false; live = false }
  }, [root, path])
  if (!path || !markdown.test(path)) return <p className="wj-note">{zh ? '打开 Markdown 文稿后查看历史。' : 'Open a Markdown file to see local history.'}</p>
  const row = rows?.[index]
  async function act(clear: boolean): Promise<void> {
    if (!path || !row || busy) return
    const prompt = clear ? (zh ? '清除此文稿的本地历史？' : 'Clear local history for this file?') :
      (zh ? '将所选版本恢复为当前草稿？将先备份当前内容。已开启的自动保存仍会生效。' : 'Back up the current text and restore this draft? Autosave will still apply if enabled.')
    if (!await confirmDialog(prompt, path, clear ? zh ? '清除历史' : 'Clear history' : zh ? '恢复草稿' : 'Restore draft', { presentation: clear ? 'discard' : 'file' })) return
    const live = useWriteWorkspaceStore.getState()
    if (!mounted.current || live.workspaceRoot !== root || live.activeFilePath !== path || live.documentEpoch !== epoch) return
    setBusy(true)
    try {
      if (clear) { await clearWorkHistory(root, path); setRows([]); return }
      await snapshotWorkText(root, path, current, true)
      if (!mounted.current) return
      const s = useWriteWorkspaceStore.getState()
      if (s.activeFilePath !== path || s.workspaceRoot !== root || s.documentEpoch !== epoch || s.fileContent !== current ||
        s.fileError || s.fileTruncated || s.fileLoading || s.pendingAgentReview || s.reviewActive || s.saveStatus === 'saving') return setFailed(true)
      s.setFileContent(row.content)
      close()
    } catch { setFailed(true) } finally { setBusy(false) }
  }
  return <div className="wj-stack">
    <p className="wj-note">{zh ? '本机保存前快照 · 每篇最多 20 份 · 两分钟内连续保存合并 · 超过 50 万字符不备份' : 'Local pre-save snapshots · up to 20 per file · 2 min intervals · 500k character limit'}</p>
    {failed && <p role="alert" className="wj-note">{zh ? '历史不可用或文稿已变化，请刷新。' : 'History unavailable or the draft changed. Refresh to retry.'}</p>}
    {row ? <>
      <div className="wj-bar"><select aria-label={zh ? '本地快照' : 'Local snapshot'} value={index} disabled={busy} onChange={(e) => setIndex(+e.target.value)}>
        {rows?.map(({ at }, i) => <option value={i} key={i}>{new Date(at).toLocaleString()}</option>)}</select>
        <button className="wj-button" type="button" disabled={busy || unavailable || current.length > 500000 || current === row.content} onClick={() => void act(false)}>{zh ? '恢复为草稿' : 'Restore draft'}</button>
        <button className="wj-button" type="button" disabled={busy} onClick={() => void act(true)}>{zh ? '清除历史' : 'Clear history'}</button>
      </div>
      <div className="wj-compare">{[row.content, current].map((body, i) => <div key={i}><strong>{i ? (zh ? '当前文稿' : 'Current') : (zh ? '本地快照' : 'Snapshot')}</strong><pre>{body}</pre></div>)}</div>
    </> : rows && <p className="wj-note">{zh ? '当前文稿还没有本地快照。' : 'No snapshots for this document yet.'}</p>}
  </div>
}
