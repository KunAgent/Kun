import { memo, useEffect, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, CheckCircle2, ChevronRight, CircleAlert, FileText, ImageOff, TriangleAlert } from 'lucide-react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkFrontmatter from 'remark-frontmatter'
import { WorkbenchSurfaceErrorBoundary } from '../../WorkbenchSurfaceErrorBoundary'
import { publishDetail, publishErrors, publishWarnings, publishPreflight, type PublishCode, type PublishIssue } from './publish-checks'
import { workLineRange } from '../../../write/work-headings'
import { publishCopy, type PublishCopy } from './publish-copy'
import { readPublishImage, type PublishDocument, type PublishInput } from './publish-target'
import type { OpenLocation } from './WorkLibrary'
import './work-publish.css'

type Props = PublishInput & {
  report?: Report
  partial?: boolean
  activeFilePath: string | null
  onOpen: OpenLocation
}

type Report = ReturnType<typeof publishPreflight>

function PublishImage({ root, relative, alt, label }: {
  root: string; relative?: string; alt: string; label: string
}): ReactElement {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    if (!relative) return
    let live = true
    void readPublishImage(root, relative).then((value) => {
      if (live) setSrc(value)
    })
    return () => { live = false }
  }, [root, relative])
  return src
    ? <img src={src} alt={alt} decoding="async" loading="lazy" onError={() => setSrc(undefined)} />
    : <span className="wp-image" title={label}><ImageOff size={14} aria-hidden />{alt || label}</span>
}

const Preview = memo(function Preview({ doc, report, root, copy, onOpen }: {
  doc: PublishDocument; report: Report; root: string; copy: PublishCopy; onOpen: Props['onOpen']
}): ReactElement {
  const components = useMemo<Components>(() => ({
    img: ({ src, alt }) => {
      const relative = typeof src === 'string' ? src : undefined
      return <PublishImage key={`${root}:${relative ?? ''}`} root={root} relative={relative} alt={alt ?? ''} label={copy.unavailable} />
    },
    a: ({ href, children }) => {
      const target = href && report.index.resolve(href, doc.relative, false)
      if (target && target.kind === 'file') {
        const dest = report.index.docs.get(target.relative)
        const line = report.anchorLine(target.relative, target.fragment)
        const end = workLineRange(target.fragment)?.lineEnd
        if (dest && (!target.fragment || line)) {
          return (
            <button type="button" className="wp-link" title={publishDetail(href)} onClick={() => end ? onOpen(dest.path, line, undefined, end) : onOpen(dest.path, line)}>
              {children}
            </button>
          )
        }
      }
      return <span className="wp-link">{children}</span>
    }
  }), [copy, doc.relative, onOpen, report, root])

  return (
    <article className="wp-markdown">
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm, remarkFrontmatter]}
        components={components}
        urlTransform={(url, key) => {
          // These values are props for the two passive components above. No
          // source URL, raw HTML, or executable code renderer reaches the DOM.
          const target = report.index.resolve(url, doc.relative, key === 'src')
          if (target.kind !== 'file') return undefined
          return key === 'src' ? target.relative : key === 'href' ? url : undefined
        }}
      >{doc.content}</ReactMarkdown>
    </article>
  )
})

const pageSize = 40
function IssueGroup({ items, label, error, copy, onOpen }: {
  items: PublishIssue[]; label: string; error: boolean; copy: PublishCopy; onOpen: Props['onOpen']
}): ReactElement {
  const [limit, setLimit] = useState(pageSize)
  const Icon = error ? CircleAlert : TriangleAlert
  return (
    <details className="wp-group" open>
      <summary>
        <ChevronRight className="wp-chevron" size={14} aria-hidden />
        <Icon className={error ? 'wp-error' : 'wp-warning'} size={15} aria-hidden />
        {label}<span>{items.length}</span>
      </summary>
      {items.slice(0, limit).map(({ document, line, detail }, i) => {
        const location = publishDetail(document.relative)
        const description = publishDetail(detail)
        return (
          <button key={`${document.path}:${line}:${i}`} type="button" className="wp-row"
            onClick={() => onOpen(document.path, line)} title={`${location}:${line}\n${description}`}>
            <span className="wp-location"><bdi>{location}</bdi><span>:{line}</span>
              {document.dirty && <i title={copy.unsaved} aria-label={copy.unsaved} />}
            </span>
            <bdi>{description}</bdi>
            <ArrowUpRight size={14} aria-hidden />
          </button>
        )
      })}
      {items.length > limit && <button type="button" className="wp-more" onClick={() => setLimit(limit + pageSize)}>
        {copy.more} ({items.length - limit})
      </button>}
    </details>
  )
}

export function WorkPublish({ report: prepared, partial, workspaceRoot, activeFilePath, documents, files, ignored, untracked, onOpen }: Props): ReactElement {
  const { i18n } = useTranslation('common')
  const copy = publishCopy(i18n.resolvedLanguage || i18n.language)
  const [pane, setPane] = useState<'checks' | 'preview'>('checks')
  const report = useMemo(() => prepared ?? publishPreflight({ workspaceRoot, documents, files, ignored, untracked }),
    [prepared, workspaceRoot, documents, files, ignored, untracked])
  const active = documents.find((doc) => doc.path === activeFilePath)
  const activeName = active && publishDetail(active.relative)
  const groups = useMemo(() => {
    const map = new Map<PublishCode, PublishIssue[]>()
    for (const issue of report.issues) {
      const items = map.get(issue.code) ?? []
      items.push(issue)
      map.set(issue.code, items)
    }
    return map
  }, [report])
  const errors = publishErrors.reduce((n, key) => n + (groups.get(key)?.length ?? 0), 0)
  const dirty = report.checked.filter((doc) => doc.dirty).length

  return (
    <div className="work-publish" data-pane={pane}>
      <div className="wp-switch">
        {(['checks', 'preview'] as const).map((key) => (
          <button key={key} type="button" aria-pressed={pane === key} onClick={() => setPane(key)}>{copy[key]}</button>
        ))}
      </div>
      <div className="wp-panes">
        <section className="wp-checks" aria-label={copy.checks}>
          <div className="wp-bar" role="status">
            <span><CircleAlert size={15} className="wp-error" aria-hidden />{copy.errors} <strong>{errors}</strong></span>
            <span><TriangleAlert size={15} className="wp-warning" aria-hidden />{copy.warnings} <strong>{report.issues.length - errors}</strong></span>
          </div>
          <div className="wp-scroll" tabIndex={0}>
            {!partial && !report.issues.length && <div className="wp-empty">
              {report.checked.length > 0 ? <><CheckCircle2 className="wp-clean" size={26} aria-hidden />{copy.clean}</> : copy.empty}
            </div>}
            {[...publishErrors, ...publishWarnings].map((code, i) => {
              const items = groups.get(code)
              return items && <IssueGroup key={code} items={items} label={copy[code]} copy={copy}
                error={i < publishErrors.length} onOpen={onOpen} />
            })}
          </div>
          <div className="wp-foot">{copy.files}: {report.checked.length}{dirty > 0 && ` · ${copy.unsaved}: ${dirty}`}</div>
        </section>
        <section className="wp-preview" aria-label={copy.preview}>
          <div className="wp-bar">
            <FileText size={15} aria-hidden />
            <bdi title={activeName}>{activeName ?? copy.preview}</bdi>
            {active?.dirty && <small>{copy.unsaved}</small>}
            {active && <button type="button" title={copy.open} aria-label={copy.open} onClick={() => onOpen(active.path)}>
              <ArrowUpRight size={16} aria-hidden />
            </button>}
          </div>
          <div className="wp-scroll" key={active?.path} tabIndex={0}>
            {active?.content.trim() ? (
              <WorkbenchSurfaceErrorBoundary surface="WorkPublish" resetKey={active.content}>
                <Preview root={workspaceRoot} doc={active} copy={copy} report={report} onOpen={onOpen} />
              </WorkbenchSurfaceErrorBoundary>
            ) : <div className="wp-empty">{active ? copy.blank : copy.select}</div>}
          </div>
          <div className="wp-foot">{copy.offline}</div>
        </section>
      </div>
    </div>
  )
}
