import { FileText } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type { Nodes } from 'mdast'
import { parseWorkMdast } from '@shared/markdown/parse-mdast'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { normalizeWritePath } from '../../write/write-path-normalization'
import { requestThumbnail, type Thumbnail, type ThumbnailInput } from './work-document-thumbnail'
import './work-document-thumbnail.css'

// Render only text and structural spans. In particular no HTML, image URLs, links
// or interactive elements are mounted inside the home button.
function fragment(node: Nodes, index: number): ReactElement | null {
  if (node.type === 'html' || node.type === 'yaml' || node.type === 'definition') return null
  const content = 'children' in node ? node.children.map(fragment)
    : 'value' in node ? node.value : 'alt' in node ? node.alt : null
  return <span key={index} data-part={node.type}>{content}</span>
}

function MarkdownPage({ text }: { text: string }): ReactElement {
  const blocks = useMemo(() => {
    try { return parseWorkMdast(text).children.slice(0, 36).map(fragment) } catch { return text }
  }, [text])
  return <span className="work-mini-markdown">{blocks}</span>
}

export function WorkDocumentThumbnail({
  workspaceRoot, path, position, size, mtimeMs, active = true, onChapter
}: ThumbnailInput & {
  active?: boolean
  onChapter?: (chapter: string | undefined) => void
}): ReactElement {
  const match = useWriteWorkspaceStore((s) => s.workspaceRoot === workspaceRoot)
  const draft = useWriteWorkspaceStore((s) => {
    if (s.workspaceRoot !== workspaceRoot || !active) return undefined
    const doc = s.documentsByPath?.[normalizeWritePath(path)]
    return doc?.kind === 'text' ? doc.fileContent : doc?.kind === 'pdf' ? doc.pdfDataBase64 : undefined
  })
  const available = draft != null || (typeof window !== 'undefined' && Boolean(
    /\.pdf$/i.test(path) ? window.kunGui?.readWorkspacePdf : window.kunGui?.readWorkspaceFile
  ))
  const [snapshot, setSnapshot] = useState<{ input: ThumbnailInput; value: Thumbnail }>()
  const input = useMemo(() => ({ workspaceRoot, path, position, size, mtimeMs, draft }),
    [workspaceRoot, path, position, size, mtimeMs, draft])
  useEffect(() => {
    if (!active || !match || !available) return
    const request = requestThumbnail(input, input.draft)
    let live = true
    void request.result.then((value) => { if (live) setSnapshot({ input, value }) })
    return () => { live = false; request.release() }
  }, [input, active, match, available])
  const preview = !available ? null : match && snapshot?.input === input ? snapshot.value : undefined
  const chapter = preview?.kind === 'text' ? preview.chapter : undefined
  useEffect(() => { onChapter?.(chapter) }, [chapter, onChapter])
  return <span className="work-document-thumbnail" aria-hidden="true">
    {preview?.kind === 'pdf' ? <img alt="" draggable={false} src={preview.url} />
      : preview?.kind === 'text' ? <MarkdownPage text={preview.text} />
        : preview === null ? <FileText size={28} strokeWidth={1.3} />
          : active && <span className="work-thumbnail-skeleton" />}
  </span>
}
