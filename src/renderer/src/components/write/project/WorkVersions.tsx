import { confirmDialog } from '../../../lib/confirm-dialog'
import { useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { GitBranch, History, Upload } from 'lucide-react'
import type { GitWorkingState } from '@shared/git-commit'
import { writingPath, type WritingVersionRequest, type WritingVersionResult } from '@shared/writing-version'
import { useWriteWorkspaceStore } from '../../../write/write-workspace-store'
import { normalizeWritePath } from '../../../write/write-path-normalization'
import { snapshotWorkText } from '../../../write/work-local-history'
import { closeProject } from './project-request'
import type { OpenLocation } from './WorkLibrary'

type Props = {
  root: string; active: string | null; refresh: number; busy: boolean
  setBusy: (busy: boolean) => void; onOpen: OpenLocation
}
type Review = Extract<WritingVersionResult, { type: 'review' }>
type HistoryResult = Extract<WritingVersionResult, { type: 'history' }>
type Historical = Extract<WritingVersionResult, { type: 'show' }> & { sha: string; path: string }

function VersionDiff({ text }: { text: string }): ReactElement {
  // Coalesce consecutive lines to avoid one DOM element per line in large documents.
  const runs: { kind: string; lines: string[] }[] = []
  for (const line of text.split('\n')) {
    const kind = /^(?:diff --git|@@|--- |\+\+\+ |index )/.test(line) ? 'context'
      : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : 'plain'
    if (runs.at(-1)?.kind !== kind) runs.push({ kind, lines: [] })
    runs.at(-1)!.lines.push(line)
  }
  return <pre className="wj-diff">{runs.map(({ kind, lines }, i) => <span key={i} data-tone={kind}>{lines.join('\n')}{'\n'}</span>)}</pre>
}

export function WorkVersions({ root, active, refresh, busy, setBusy, onOpen }: Props): ReactElement {
  const zh = useTranslation().i18n.language?.startsWith('zh')
  const [status, setStatus] = useState<GitWorkingState>()
  const [revision, setRevision] = useState(0)
  const [paths, setPaths] = useState<string[]>([])
  const [review, setReview] = useState<Review>()
  const [history, setHistory] = useState<HistoryResult>()
  const [old, setOld] = useState<Historical>()
  const [message, setMessage] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const docs = useWriteWorkspaceStore((s) => s.documentsByPath)
  useEffect(() => {
    let live = true
    setStatus(undefined)
    setPaths([])
    setReview(undefined)
    setHistory(undefined)
    setOld(undefined)
    setError('')
    if (!window.kunGui?.getGitWorkingState) {
      setError(zh ? '请在桌面端查看版本。' : 'Open the desktop app to view versions.')
      return
    }
    void window.kunGui.getGitWorkingState(root).then((result) => {
      if (live) setStatus(result)
    }, (e: unknown) => { if (live) setError(String(e)) })
    return () => { live = false }
  }, [root, active, refresh, revision, zh])

  if (!status?.ok) return <p role="status" className="wj-note">{error || status?.message || (zh ? '读取 Git 状态…' : 'Reading Git status…')}</p>
  const { head, headOid, branch, pushRemote, staged, unstaged, behind, ahead, upstream } = status
  const repo = normalizeWritePath(status.repositoryRoot).replace(/\/$/, '') + '/'
  const folder = normalizeWritePath(root).replace(/\/$/, '') + '/'
  const file = normalizeWritePath(active ?? '')
  const current = file.startsWith(repo) ? file.slice(repo.length) : ''
  const unsafe = new Set(Object.values(docs).filter((doc) => doc.saveStatus !== 'saved' || doc.fileLoading || doc.reviewActive ||
    doc.fileTruncated || doc.fileError || doc.pendingAgentReview || (doc.kind === 'text' && doc.fileContent !== doc.persistedContent))
    .map((doc) => normalizeWritePath(doc.path)))
  const changes = unstaged.filter((entry) => writingPath(entry.path) && (repo + entry.path).startsWith(folder))
  const locked = status.truncated || !branch || !!staged.length || unstaged.some((e) => e.status === 'conflicted')
  const cannotReview = busy || locked || !paths.length || paths.some((path) => unsafe.has(repo + path))
  const canSync = repo === folder && !!pushRemote && !!headOid && !!branch
  const canWrite = typeof window.kunGui.writingVersion === 'function'
  const dirty = unsafe.size > 0
  const added = changes.filter((entry) => !paths.includes(entry.path) && entry.status === 'untracked' && !/\.(md|mdx|markdown)$/i.test(entry.path))

  async function run(request: WritingVersionRequest): Promise<void> {
    if (busy || root !== useWriteWorkspaceStore.getState().workspaceRoot) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await window.kunGui.writingVersion(request)
      if (!result.ok) { setReview(undefined); setError(result.message); return }
      if (result.type === 'history') { setHistory(result); setOld(undefined); setReview(undefined) }
      if (result.type === 'show' && request.action === 'show') setOld({ ...result, path: request.path, sha: request.sha })
      if (result.type === 'review') { setReview(result); setHistory(undefined); setOld(undefined) }
      if (result.type === 'done') {
        const label = request.action === 'commit' ? (zh ? '已提交到本地，未推送' : 'Committed locally, not pushed') :
          request.action === 'fetch' ? (zh ? '已获取远端信息，未合并' : 'Fetched, not merged') : (zh ? '已推送' : 'Pushed')
        if (request.action === 'commit') setMessage('')
        setNotice(`${label} · ${result.message}`)
        setRevision((n) => n + 1)
      }
    } catch (e) { setError(String(e)); setReview(undefined) } finally { setBusy(false) }
  }
  async function sync(action: 'push' | 'fetch'): Promise<void> {
    if (!canSync || !branch || !headOid || !pushRemote) return
    const destination = `${pushRemote}/${branch}`
    if (action === 'push' && !await confirmDialog(zh
      ? `推送分支 ${branch} 到 ${destination}？包含截至 ${head} 的所有未推送提交，不仅是本次勾选的文稿。`
      : `Push all commits through ${head} to ${destination}? This includes earlier commits, not just the selected files.`, root, zh ? '推送' : 'Push')) return
    if (useWriteWorkspaceStore.getState().workspaceRoot !== root) return
    void run({ workspaceRoot: root, action, branch, head: headOid, remote: pushRemote })
  }
  async function restore(): Promise<void> {
    if (!active || !old || old.content === null || old.path !== current || unsafe.has(file)) return
    const before = useWriteWorkspaceStore.getState()
    if (before.activeFilePath !== active || before.activeFileKind !== 'text' || before.fileContent.length > 500000 || before.workspaceRoot !== root) return
    if (!await confirmDialog(zh ? '先备份，再将这个 Git 版本恢复为草稿？自动保存仍会生效，不会自动提交。' : 'Back up and restore this version as a draft? Autosave still applies. No commit is made.', active, zh ? '恢复草稿' : 'Restore draft', { presentation: 'file' })) return
    setBusy(true)
    try {
      await snapshotWorkText(root, active, before.fileContent, true)
      const s = useWriteWorkspaceStore.getState()
      if (s.workspaceRoot !== root || s.activeFilePath !== active || s.documentEpoch !== before.documentEpoch || s.fileContent !== before.fileContent ||
        s.saveStatus !== 'saved' || s.reviewActive || s.fileLoading || s.fileTruncated || s.fileError || s.pendingAgentReview) {
        setError(zh ? '文稿状态已改变，请重新核对。' : 'The document changed. Review it again.')
        return
      }
      s.setFileContent(old.content.replace(/^\uFEFF/, ''))
      closeProject()
      onOpen(active)
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  const summary = zh ? '版本说明' : 'Commit message'
  const captions = { modified: '修改', untracked: '新增', added: '新增', deleted: '删除', typechange: '类型变更', renamed: '改名', copied: '复制', conflicted: '冲突' }
  return <div className="wj-stack">
    <div className="wj-bar"><GitBranch size={15} /><strong>{branch ?? 'HEAD'} · {head ?? '—'}</strong>
      <span className="wj-root">{upstream ? `${upstream} ↑${ahead} ↓${behind}` : (zh ? '未跟踪远端分支' : 'No upstream')}</span>
      {canSync && canWrite && <>
        <button className="wj-button" type="button" disabled={busy} onClick={() => sync('fetch')}>{zh ? '获取远端信息' : 'Fetch'}</button>
        <button className="wj-button" type="button" disabled={busy || !!behind || locked} onClick={() => sync('push')}><Upload size={13} />{zh ? '推送分支' : 'Push branch'}</button>
      </>}
    </div>
    {!canWrite && <p className="wj-warning">{zh ? '请在桌面端操作版本。' : 'Open the desktop app for Git operations.'}</p>}
    {locked && <p className="wj-warning">{staged.length ? (zh ? '已有暂存内容，请先在 Git 中单独处理。Work 不会更改它。' : 'Resolve staged changes in Git first. Work will not touch them.') :
      (zh ? '存在冲突、分离的 HEAD 或不完整状态。请先在 Git 中处理。' : 'Resolve conflicts, detached HEAD or incomplete status in Git first.')}</p>}
    {!!behind && <p className="wj-warning">{zh ? '远端有新版本，请先在 Git 中合并。' : 'Merge remote changes in Git before pushing.'}</p>}
    {dirty && <p className="wj-note">{zh ? '未保存、冲突或未完整加载的文稿不可勾选。' : 'Save drafts and resolve conflicts before selecting those files.'}</p>}
    {(error || notice || busy) && <p className={error ? 'wj-warning' : 'wj-note'} role="status">{error || notice || (zh ? '正在处理…' : 'Working…')}</p>}
    <div className="wj-bar">
      <button type="button" className="wj-button" disabled={busy} onClick={() => { setHistory(undefined); setOld(undefined) }}>{zh ? '写作变更' : 'Writing changes'} · {changes.length}</button>
      {canWrite && head && writingPath(current) && <button type="button" className="wj-button" disabled={busy}
        onClick={() => void run({ workspaceRoot: root, action: 'history', path: current })}><History size={13} />{zh ? '当前文件历史' : 'File history'}</button>}
    </div>
    <div className="wj-compare wj-versions">
      <div className="wj-scroll">
        {history ? <><div className="wj-note">{current} · {zh ? '最近 50 次' : 'Last 50'}</div>
          {!history.entries.length && <p className="wj-note">{zh ? '尚无提交' : 'No commits'}</p>}
          {history.entries.map((entry) => <button type="button" key={entry.sha} className="wj-row wj-main" disabled={busy} aria-pressed={entry.sha === old?.sha}
            onClick={() => void run({ workspaceRoot: root, action: 'show', sha: entry.sha, path: current })}><small>{entry.at} · {entry.sha.slice(0, 7)}</small>{entry.subject}</button>)}
        </> : <>
          {!changes.length && <p className="wj-note">{zh ? '暂无未暂存的文稿或图片变更。' : 'No unstaged document or image changes.'}</p>}
          {changes.map((entry) => <label className="wj-row" key={entry.path}>
            <input type="checkbox" disabled={!canWrite || busy || locked || entry.status === 'typechange' || unsafe.has(repo + entry.path) || (!paths.includes(entry.path) && paths.length >= 100)}
              checked={paths.includes(entry.path)} onChange={(e) => { setPaths(e.target.checked ? [...paths, entry.path] : paths.filter((p) => p !== entry.path)); setReview(undefined) }} />
            <span className="wj-main">{entry.path}<small>{zh ? captions[entry.status] : entry.status} {entry.additions !== null && `+${entry.additions} −${entry.deletions}`}</small></span>
          </label>)}
        </>}
      </div>
      <div className="wj-scroll">
        {old ? <>{old.content !== null && <details><summary>{zh ? '查看当时的全文' : 'View full text'}</summary><pre>{old.content}</pre></details>}<VersionDiff text={old.diff} /></>
          : review ? <VersionDiff text={review.diff} /> : <p className="wj-note">{history ? (zh ? '选择一次提交以查看差异。' : 'Select a commit to inspect changes.')
          : (zh ? '仅提交明确勾选的已保存文件。先核对差异，再创建本地版本。' : 'Select saved files, then review the exact changes before committing locally.')}</p>}
      </div>
    </div>
    {history ? old?.content != null && <button className="wj-button" type="button" disabled={busy || unsafe.has(file) || (Object.values(docs).find((d) => normalizeWritePath(d.path) === file)?.fileContent.length ?? Infinity) > 500000}
      onClick={() => void restore()}>{zh ? '恢复为草稿' : 'Restore draft'}</button> : <>
      {!!paths.length && !!added.length && <p className="wj-note">{zh ? `另有 ${added.length} 张新增图片未勾选，请核对文稿引用。` : `${added.length} new images not selected. Check your references.`}</p>}
      <div className="wj-bar"><input aria-label={summary} maxLength={4000} placeholder={summary} value={message} disabled={busy} onChange={(e) => setMessage(e.target.value)} />
        <button className="wj-button" type="button" disabled={cannotReview || !canWrite} onClick={() => void run({ workspaceRoot: root, action: 'review', paths })}>{zh ? '核对差异' : 'Review'} · {paths.length}</button>
        <button className="wj-button" type="button" disabled={cannotReview || !message.trim() || !review} onClick={async () => {
          if (!review || !await confirmDialog(`${zh ? '仅提交到本地' : 'Commit locally only'} · ${review.stamp.branch}`,
            `${message}\n\n${paths.join('\n')}`, zh ? '提交本地版本' : 'Commit locally')) return
          if (useWriteWorkspaceStore.getState().workspaceRoot !== root) return
          void run({ workspaceRoot: root, action: 'commit', message, paths, stamp: review.stamp })
        }}>{zh ? '提交本地版本' : 'Commit locally'}</button>
      </div>
    </>}
  </div>
}
