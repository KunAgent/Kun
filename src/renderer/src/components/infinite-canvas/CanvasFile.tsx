import { useEffect, useState, type ReactElement } from 'react'
import { KubaiArrowUp as ArrowUp, KubaiFileText as FileText, KubaiFolder as Folder, KubaiFolderOpen as FolderOpen, KubaiRefresh as RefreshCw } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import type { WorkspaceEntry } from '@shared/workspace-file'
import { leaf } from './canvas-model'
import { safeFile } from './canvas-storage'

type Result = { entries?: WorkspaceEntry[]; content?: string; truncated?: boolean; image?: string; error?: string }

async function read(workspaceRoot: string, directory: string, path?: string): Promise<Result> {
  const api = window.kunGui
  if (!path) {
    const result = await api.listWorkspaceDirectory({ workspaceRoot, path: directory || undefined })
    return result.ok ? { entries: result.entries } : { error: result.message }
  }
  if (!safeFile(path)) throw new Error('Invalid workspace path')
  if (/\.(avif|png|jpe?g|gif|webp|ico|bmp|heic|tiff?)$/i.test(path)) {
    const result = await api.readWorkspaceImage({ workspaceRoot, path: `./${path}` })
    return result.ok ? { image: result.dataUrl } : { error: result.message }
  }
  const result = await api.readWorkspaceFile({ workspaceRoot, path: `./${path}`, maxBytes: 256 * 1024 })
  return result.ok ? { content: result.content, truncated: result.truncated } : { error: result.message }
}

const parent = (path: string) => path.split('/').slice(0, -1).join('/')

export function CanvasFile({ root, path, active, onFile }: {
  root: string; path?: string; active: boolean; onFile: (path?: string) => void
}): ReactElement {
  const zh = useTranslation('common').i18n.language.startsWith('zh')
  const [directory, setDirectory] = useState(() => parent(path || ''))
  const [result, setResult] = useState<Result>()
  const [reload, setReload] = useState(0)
  const [filter, setFilter] = useState('')
  useEffect(() => {
    if (!active) return
    let current = true
    setResult(undefined)
    void read(root, directory, path).then(value => {
      if (current) setResult(value)
    }, error => {
      if (current) setResult({ error: error instanceof Error ? error.message : String(error) })
    })
    return () => { current = false }
  }, [active, root, directory, path, reload])
  const entries = result?.entries?.filter(item => item.name.toLowerCase().includes(filter.trim().toLowerCase()))
  const up = path ? (zh ? '选择其他文件' : 'Choose another file') : (zh ? '上一级' : 'Up')
  const refresh = zh ? '刷新' : 'Refresh'
  return <div className="ic-file">
    <div className="ic-row ic-file-bar">
      <button disabled={!path && !directory} aria-label={up} title={up} onClick={() => {
        setFilter('')
        if (path) onFile()
        else setDirectory(parent(directory))
      }}>{path ? <FolderOpen /> : <ArrowUp />}</button>
      <span title={path || directory || root}>{path || directory || leaf(root)}</span>
      <button aria-label={refresh} title={refresh} onClick={() => setReload(n => n + 1)}><RefreshCw /></button>
    </div>
    {!path && <input value={filter} onChange={e => setFilter(e.target.value)} placeholder={zh ? '筛选当前目录' : 'Filter this folder'} />}
    <div className="ic-file-body">
      {!result && <p>{zh ? '读取中…' : 'Loading…'}</p>}
      {result?.error && <p role="alert">{result.error}</p>}
      {entries?.map(entry => {
        const next = directory ? `${directory}/${entry.name}` : entry.name
        const folder = entry.type === 'directory'
        return <button key={entry.name} disabled={!safeFile(next)} title={entry.name} onClick={() => {
          setFilter('')
          if (folder) setDirectory(next)
          else onFile(next)
        }}>{folder ? <Folder /> : <FileText />}<span>{entry.name}</span></button>
      })}
      {entries?.length === 0 && <p>{zh ? '没有匹配的文件' : 'No files found'}</p>}
      {result?.image && <img src={result.image} alt={path} />}
      {result?.content !== undefined && <pre>{result.content}</pre>}
      {result?.truncated && <p>{zh ? '仅预览文件开头' : 'Showing the beginning of this file only'}</p>}
    </div>
  </div>
}
