import { useDeferredValue, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, FileText, Image, Search } from 'lucide-react'
import { readBrowserStorageItem, writeBrowserStorageItem } from '../../../lib/browser-storage'
import { relativeWorkLink } from '../../../write/work-link'
import { bookOrder, excluded, reviewDraft, searchProject, wordCount, type Project, type Report } from './project-index'
import type { PublishDocument } from './publish-target'

export type OpenLocation = (path: string, line?: number, excerpt?: string, lineEnd?: number) => void
export type LibraryProps = {
  project: Project; report: Report; active?: PublishDocument; onOpen: OpenLocation
  onAsk: (draft: string) => void
}

function useLanguage(): boolean {
  return !!useTranslation().i18n.language?.startsWith('zh')
}

function CopyLink({ value }: { value: string }): ReactElement {
  const zh = useLanguage()
  const [result, setResult] = useState<string>()
  return <button type="button" title={value} className="wj-button" onClick={async () => {
    try { await navigator.clipboard.writeText(value); setResult(zh ? '已复制' : 'Copied') }
    catch { setResult(zh ? '复制失败' : 'Copy failed') }
  }} onBlur={() => setResult(undefined)}><Copy size={13} />{result ?? (zh ? '复制链接' : 'Copy link')}</button>
}

function linkLabel(text: string): string {
  return text.replace(/[\\[\]]/g, '\\$&').replace(/[\r\n]+/g, ' ')
}

export function WorkSearch({ project, report, active, onOpen }: LibraryProps): ReactElement {
  const zh = useLanguage()
  const [value, setValue] = useState('')
  const [folder, setFolder] = useState('')
  const [skip, setSkip] = useState(false)
  const query = useDeferredValue(value.trim())
  const folders = useMemo(() => {
    const paths = new Set<string>()
    for (const doc of project.documents) {
      let dir = ''
      for (const name of doc.relative.split('/').slice(0, -1)) paths.add(dir += `${name}/`)
    }
    return [...paths].sort()
  }, [project])
  const result = useMemo(() => searchProject(report, query, folder, skip), [report, query, folder, skip])
  const label = zh ? '搜索文件名、正文、标题和元数据' : 'Search paths, text, headings and metadata'
  return <div className="wj-stack">
    <div className="wj-bar"><Search size={16} /><input autoFocus type="search" value={value} placeholder={label} aria-label={label}
      onChange={(event) => setValue(event.target.value)} onKeyDown={(e) => {
        const hit = result.hits[0]
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && hit && value.trim() === query) onOpen(hit.doc.path, hit.line, hit.excerpt)
      }} />
      <select aria-label={zh ? '目录' : 'Folder'} value={folder} onChange={(e) => setFolder(e.target.value)}>
        <option value="">{zh ? '所有目录' : 'All folders'}</option>{folders.map((f) => <option key={f}>{f}</option>)}
      </select>
      <label><input type="checkbox" checked={skip} onChange={() => setSkip(!skip)} />{zh ? '跳过代码行' : 'Skip code lines'}</label>
    </div>
    <div className="wj-note" role="status">{zh ? `${result.files} 篇 · ${result.count} 条匹配` : `${result.files} files · ${result.count} matches`}
      {result.count > result.hits.length && (zh ? ' · 仅显示前 300 条' : ' · First 300 only')}</div>
    <div className="wj-scroll">
      {result.hits.map(({ doc, line, sample, offset, excerpt }) => <div key={`${doc.path}:${line}`} className="wj-row">
        <button type="button" className="wj-main" onClick={() => onOpen(doc.path, line, excerpt)}>
          {line > 0 && <small>{doc.relative}:{line}{doc.dirty ? ' ●' : ''}</small>}
          <span>{sample.slice(0, offset)}<mark>{sample.slice(offset, offset + query.length)}</mark>{sample.slice(offset + query.length)}{!line && doc.dirty ? ' ●' : ''}</span>
        </button>
        {active && <CopyLink value={`[${linkLabel(doc.relative.split('/').pop()!)}](${relativeWorkLink(active.relative, doc.relative)}${line ? `#L${line}` : ''})`} />}
      </div>)}
    </div>
  </div>
}

export function WorkAssets({ project, report, active, onOpen }: LibraryProps): ReactElement {
  const zh = useLanguage()
  const [filter, setFilter] = useState('')
  const [unused, setUnused] = useState(false)
  const refs = useMemo(() => {
    const links = new Map<string, Array<{ path: string; doc: PublishDocument; line: number }>>()
    for (const doc of report.checked) for (const ref of report.scans.get(doc.relative)?.references ?? []) {
      const target = report.index.resolve(ref.url, doc.relative, ref.image)
      if (target.kind !== 'file' || target.relative === doc.relative) continue
      if (!links.has(target.relative)) links.set(target.relative, [])
      links.get(target.relative)!.push({ path: doc.path, doc, line: ref.line })
    }
    return links
  }, [report])
  const images = [...project.files].filter((file) => /\.(?:png|jpeg|jpg|gif|webp|avif|svg|bmp)$/i.test(file) &&
    !excluded(file, project.ignored) && (!unused || !refs.has(file)) && file.toLowerCase().includes(filter.toLowerCase()))
  function references(path: string): ReactElement[] {
    return (refs.get(path) ?? []).map(({ doc, line }, i) => <button className="wj-ref" type="button" key={i}
      onClick={() => onOpen(doc.path, line)}>{doc.relative}:{line}</button>)
  }
  return <div className="wj-stack">
    <div className="wj-bar"><Image size={16} /><input type="search" placeholder={zh ? '查找图片' : 'Find images'} value={filter} onChange={(e) => setFilter(e.target.value)} />
      <label><input type="checkbox" checked={unused} onChange={() => setUnused(!unused)} />{zh ? '仅未发现引用' : 'No known references'}</label></div>
    <div className="wj-scroll">
      {active && <><h3>{zh ? '引用当前文章' : 'Links to current file'} · {refs.get(active.relative)?.length ?? 0}</h3>{references(active.relative)}</>}
      <h3>{zh ? '项目图片' : 'Project images'} · {images.length}</h3>
      <p className="wj-note">{zh ? '仅统计已扫描文稿中的 Markdown 引用。未发现引用不代表可以安全删除。' : 'Only Markdown references in scanned drafts are counted. Other references may exist.'}</p>
      {images.slice(0, 400).map((path) => <div key={path} className="wj-row">
        <div className="wj-main"><span>{path}</span>{refs.has(path) && <details><summary>{zh ? '查看引用' : 'References'} · {refs.get(path)?.length}</summary>{references(path)}</details>}</div>
        {active && <CopyLink value={`![${linkLabel(path.split('/').pop()!.replace(/\.[^.]+$/, ''))}](${relativeWorkLink(active.relative, path)})`} />}
      </div>)}
      {images.length > 400 && <p>{zh ? '请缩小搜索范围，仅显示前 400 张。' : 'First 400 shown. Refine your search.'}</p>}
    </div>
  </div>
}

export function WorkBook({ project, report, active, onOpen, onAsk }: LibraryProps): ReactElement {
  const zh = useLanguage()
  const key = `kun.work.book.v1:${project.workspaceRoot}`
  const [done, setDone] = useState(() => {
    try { return new Set<string>(JSON.parse(readBrowserStorageItem(key) ?? '[]')) } catch { return new Set<string>() }
  })
  const [all, setAll] = useState(false)
  const [term, setTerm] = useState(() => readBrowserStorageItem(key + ':terms') ?? '')
  const [selected, setSelected] = useState<string[]>([])
  const [question, setQuestion] = useState(zh ? '检查章节衔接、观点矛盾与术语一致性。' : 'Check continuity, conflicting claims and terminology.')
  const chapters = useMemo(() => (all ? report.checked : bookOrder(report)).map((doc) => ({
    doc, headings: report.scans.get(doc.relative)?.headings ?? [], count: wordCount(doc.content)
  })), [report, all])
  const [preview, setPreview] = useState('')
  const terms = useDeferredValue(term).split(/[,，]/).map((s) => s.trim()).filter(Boolean).slice(0, 8)
  const chosen = chapters.filter(({ doc }) => selected.includes(doc.path)).map(({ doc }) => doc)
  const sensitive = chosen.some((doc) => report.scans.get(doc.relative)?.issues.some((issue) => issue.code === 'sensitive'))
  const prompt = project.uncertain ? '' : reviewDraft(chosen, question, zh, report.scans)
  const task = zh ? '审阅要求' : 'Review instructions'
  return <div className="wj-stack">
    <div className="wj-bar"><strong>{zh ? '全书大纲' : 'Book outline'}</strong>
      <span>{chapters.filter(({ doc }) => done.has(doc.relative)).length}/{chapters.length} {zh ? '已完成' : 'done'} · {chapters.reduce((n, c) => n + c.count, 0).toLocaleString()} {zh ? '字（估算）' : 'words (est.)'}</span>
      <label><input type="checkbox" checked={all} onChange={() => { setAll(!all); setSelected([]) }} />{zh ? '全部文稿' : 'All files'}</label>
    </div>
    <div className="wj-bar"><input aria-label={zh ? '术语对照' : 'Terminology'} placeholder={zh ? '术语对照：智能体, Agent（逐章统计，区分大小写）' : 'Compare terms: agent, Agent (case-sensitive)'}
      value={term} maxLength={160} onChange={(e) => { setTerm(e.target.value); writeBrowserStorageItem(key + ':terms', e.target.value) }} /></div>
    <div className="wj-scroll">
      <div className="wj-note">{zh ? '按 SUMMARY.md、README.md 或文件名排序。完成状态和术语仅存本机。' : 'Ordered by SUMMARY.md, README.md or filename. Progress and terms stay local.'}</div>
      {chapters.map(({ doc, count, headings }) => <div key={doc.relative}>
        <div className="wj-row">
          <label><input type="checkbox" aria-label={`${zh ? '完成' : 'Done'} ${doc.relative}`} checked={done.has(doc.relative)} onChange={() => {
            const next = new Set(done)
            if (next.has(doc.relative)) next.delete(doc.relative); else next.add(doc.relative)
            setDone(next); writeBrowserStorageItem(key, JSON.stringify([...next]))
          }} /></label>
          <button type="button" className="wj-main" onClick={() => onOpen(doc.path)}>
            <b>{headings[0]?.text || doc.relative}{doc.dirty && ' ●'}</b><small>{doc.relative} · {count.toLocaleString()}</small>
            {terms.length > 0 && <span>{terms.map((word) => `${word} × ${doc.content.split(word).length - 1}`).join(' · ')}</span>}
          </button>
          <label><input type="checkbox" aria-label={`${zh ? '给 AI' : 'For AI'} ${doc.relative}`} checked={selected.includes(doc.path)} disabled={project.uncertain || !report.scans.has(doc.relative) || (chosen.length >= 12 && !selected.includes(doc.path))}
            onChange={(e) => setSelected(e.target.checked ? [...selected, doc.path] : selected.filter((path) => path !== doc.path))} />{zh ? '给 AI' : 'For AI'}</label>
        </div>
        {!!headings.length && <details className="wj-headings"><summary>{zh ? '小节' : 'Sections'} · {headings.length}</summary>
          {headings.map((h) => <div className="wj-row" key={h.line}>
            <button type="button" className="wj-main" style={{ paddingInlineStart: h.level * 10 }} onClick={() => onOpen(doc.path, h.line)}>{h.text}</button>
            {active && <CopyLink value={`[${linkLabel(h.text)}](${doc === active ? '' : relativeWorkLink(active.relative, doc.relative)}#${h.slug})`} />}
          </div>)}
        </details>}
      </div>)}
    </div>
    {sensitive && <p role="alert" className="wj-warning">{zh ? '所选文稿中有疑似密钥。请先在发布检查中核对，或取消勾选相关文稿。' : 'Possible secret found. Check Preflight or deselect the affected draft before preparing excerpts.'}</p>}
    <div className="wj-note">{project.uncertain ? (zh ? '未能确认 Git 忽略范围，已停用 AI 摘录。' : 'Cannot verify ignores. AI excerpts disabled.') :
      (zh ? '勾选最多 12 篇，摘录每篇开头，共最多 24,000 字符。只填入输入框，不自动发送。' : 'Pick up to 12 drafts. First 24,000 characters total. Nothing is sent automatically.')}</div>
    <div className="wj-bar"><FileText size={15} /><input aria-label={task} placeholder={task} value={question} onChange={(e) => setQuestion(e.target.value)} />
      <button type="button" className="wj-button" disabled={!prompt || project.uncertain} onClick={() => setPreview(preview === prompt ? '' : prompt)}>{zh ? '核对摘录' : 'Review excerpts'} · {chosen.length}</button></div>
    {preview === prompt && !!prompt && !project.uncertain && <div className="wj-bar"><textarea readOnly value={prompt} rows={5} aria-label={zh ? '待填入内容' : 'Draft preview'} />
      <button type="button" className="wj-button" onClick={() => onAsk(prompt)}>{zh ? '填入 Kun 输入框' : 'Add to Kun draft'}</button></div>}
  </div>
}
