import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useTranslation } from 'react-i18next'
import { readerUrls, type ReaderPage, type ReaderRequest } from '@shared/web-reader'
import { useChatStore } from '../store/chat-store'
import { setComposerDraft } from '../store/composer-draft-store'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { arrayBufferToBase64 } from '../lib/image-attachment-upload'
import { workspaceRootIdentityKey } from '../lib/workspace-path'
import { clipReaderPages, readerDraft, readerFileName, readerMarkdown, READER_DRAFT_LIMIT } from './reader-content'

const action = 'rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-xs text-ds-ink hover:bg-ds-hover disabled:opacity-40'
const primary = 'rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40'
const message = (e: unknown) => e instanceof Error ? e.message : String(e)

export default function WebReaderBody({ input, owner, close }: { input?: ReaderRequest; owner: string | null; close: () => void }) {
  const { t } = useTranslation('common')
  const [links, setLinks] = useState('')
  const [mode, setMode] = useState<ReaderRequest['mode']>('auto')
  const [requests, setRequests] = useState<ReaderRequest[]>(() => input ? [input] : [])
  const [pages, setPages] = useState<ReaderPage[]>([])
  const [selected, select] = useState(0)
  const [errors, setErrors] = useState<string[]>([])
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [root, setRoot] = useState('')
  const content = useRef<HTMLElement>(null)
  const page = pages[selected]
  const mounts = useChatStore(s => s.threads.find(thread => thread.id === owner)?.knowledgeBases)
  const [writeRoots, setWriteRoots] = useState<string[]>([])
  const destinations = mounts?.filter(mount => mount.source === 'write-workspace' && writeRoots.includes(workspaceRootIdentityKey(mount.root))) ?? []
  const destination = destinations.find(mount => mount.root === root)
  const current = () => owner === useChatStore.getState().activeThreadId

  useEffect(() => {
    if (!mounts?.length) return
    let live = true
    void rendererRuntimeClient.getSettings({ forceRefresh: true }).then(({ write }) => {
      if (live) setWriteRoots([write.defaultWorkspaceRoot, write.activeWorkspaceRoot, ...write.workspaces].filter(Boolean).map(workspaceRootIdentityKey))
    }).catch(error => { if (live) setNotice(message(error)) })
    return () => { live = false }
  }, [mounts])

  useEffect(() => {
    if (!requests.length) return
    let live = true
    setBusy(true); setErrors([]); setPages([]); select(0); setNotice('')
    // Defer one microtask so StrictMode's setup/cleanup cannot issue duplicate requests.
    void Promise.resolve().then(async () => {
      for (const item of requests) {
        if (!live) break
        try {
          const result = await window.kunGui.readWebPage(item)
          if (!result.ok) throw new Error(result.message)
          if (live) setPages(previous => [...previous, result.page])
        } catch (error) {
          if (live) setErrors(previous => [...previous, `${new URL(item.url).hostname}: ${message(error)}`])
        }
      }
      if (live) setBusy(false)
    })
    return () => { live = false }
  }, [requests])

  function submit(nextMode = mode) {
    if (input) { setRequests([{ ...input, mode: nextMode }]); return }
    const urls = readerUrls(links)
    if (!urls.length) { setErrors([t('readerInvalid')]); return }
    setRequests(urls.map(url => ({ kind: 'url', url, mode: nextMode })))
  }
  function addDraft(instruction: string, sources = [page]) {
    if (!current()) return
    const reference = readerDraft(sources, instruction, t('readerBoundary'))
    setComposerDraft(before => before ? `${before}\n\n${reference}` : reference)
    close()
  }
  async function save(toLibrary: boolean) {
    if (!current() || saving) return
    setSaving(true); setNotice('')
    try {
      if (toLibrary) {
        if (!owner || !destination) return
        const result = await clipReaderPages(pages, destination.root, window.kunGui.createWorkspaceFile)
        const indexed = !result.saved || await useChatStore.getState().reindexThreadKnowledgeBase(owner, destination.id)
        setNotice([t('readerSaved', { saved: result.saved, skipped: result.skipped }), ...result.errors, indexed ? '' : t('readerReindex')].filter(Boolean).join(' '))
      } else {
        const result = await window.kunGui.saveWorkspaceFileAs({
          suggestedName: readerFileName(page), mimeType: 'text/markdown',
          dataBase64: arrayBufferToBase64(new TextEncoder().encode(readerMarkdown(page)).buffer)
        })
        if (result.ok) setNotice(result.path)
        else if (!result.canceled) setNotice(result.message)
      }
    } catch (error) { setNotice(message(error)) } finally { setSaving(false) }
  }
  const partial = pages.some(item => item.truncated)
  const excerpt = pages.some(item => item.text.length > READER_DRAFT_LIMIT / pages.length)
  return <>
    <div className="shrink-0 space-y-2 border-b border-ds-border-muted px-5 py-3">
      <p className="text-xs leading-5 text-ds-muted">{t('readerLocal')}</p>
      {!input && <textarea value={links} maxLength={20500} spellCheck={false} disabled={busy || saving}
        onChange={e => { setLinks(e.target.value); setPages([]); setNotice(''); setErrors([]) }} rows={3}
        aria-label={t('readerLinks')} placeholder={t('readerLinks')} className="w-full rounded-lg border border-ds-border bg-ds-card p-2 text-sm" />}
      <div className="flex flex-wrap items-center gap-2">
        <select value={mode} className={action} aria-label={t('readerTitle')} disabled={busy || saving}
          onChange={e => { const next = e.target.value as ReaderRequest['mode']; setMode(next); if (input || page) submit(next) }}>
          <option value="auto">{t('readerAuto')}</option><option value="reader">{t('readerArticle')}</option><option value="full">{t('readerFull')}</option>
        </select>
        <button className={primary} type="button" disabled={busy || saving} onClick={() => submit()}>{t(busy ? 'readerLoading' : 'readerRead')}</button>
        {pages.length > 1 && <select className={`${action} min-w-0 flex-1`} aria-label={t('readerImport')} value={selected}
          onChange={e => { select(Number(e.target.value)); if (content.current) content.current.scrollTop = 0 }}>
          {pages.map((item, index) => <option key={index} value={index}>{index + 1}. {item.title || item.finalUrl}</option>)}
        </select>}
      </div>
      {errors.length > 0 && <div role="alert" className="max-h-20 overflow-auto break-words text-xs text-red-500">{errors.map((err,i) => <div key={i}>{err}</div>)}</div>}
    </div>
    <article ref={content} className="min-h-0 flex-1 overflow-auto px-6 py-5 [overflow-wrap:anywhere]">
      {page && <div className="mx-auto max-w-[65ch]">
        <h1 className="text-xl font-semibold leading-snug">{page.title || new URL(page.finalUrl).hostname}</h1>
        <div className="mb-5 mt-2 text-xs leading-5 text-ds-muted">
          <div>{[page.reading?.authors?.join(', '), page.reading?.publishedAtRaw || page.reading?.publishedAt,
            page.reading?.extractor === 'webxtract' ? 'Webxtract' : t('readerText')].filter(Boolean).join(' · ')}</div>
          <div>{page.finalUrl}</div>
          {page.truncated && <strong className="text-amber-600">{t('readerPartial')}</strong>}
        </div>
        <div className="ds-markdown leading-7 text-ds-ink">
          {page.reading?.format === 'markdown' && page.text.length <= 120_000
            ? <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={{
                img: ({ alt }) => <span className="text-ds-muted">{alt}</span>, a: ({ children }) => <span className="text-accent">{children}</span>
              }}>{page.text}</ReactMarkdown>
            : <div className="whitespace-pre-wrap">{page.text}</div>}
        </div>
      </div>}
    </article>
    {page && <footer className="max-h-[42%] shrink-0 space-y-2 overflow-auto border-t border-ds-border-muted px-5 py-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={action} onClick={() => addDraft(t('readerAskSummary'))}>{t('readerSummary')}</button>
        <button type="button" className={action} onClick={() => addDraft(t('readerAskTranslate'))}>{t('readerTranslate')}</button>
        <button type="button" className={action} onClick={() => addDraft('')}>{t('readerContext')}</button>
        {pages.length > 1 && <button type="button" className={action} disabled={busy} onClick={() => addDraft(t('readerAskCompare'), pages)}>{t('readerCompare')}</button>}
        <button type="button" disabled={saving || page.truncated} className={action} onClick={() => void save(false)}>{t('readerSave')}</button>
      </div>
      {excerpt && <p className="text-xs text-ds-muted">{t('readerLimit')}</p>}
      {destinations.length ? <div className="flex flex-wrap items-center gap-2">
        <select aria-label={t('readerDestination')} className={`${action} min-w-0 flex-auto max-w-full`} value={root} onChange={e => setRoot(e.target.value)} disabled={saving}>
          <option value="">{t('readerDestination')}</option>
          {destinations.map(item => <option key={item.id} value={item.root}>{item.name} · {item.root}</option>)}
        </select>
        <button type="button" disabled={!destination || busy || saving || !pages.some(item => !item.truncated)} className={primary} onClick={() => void save(true)}>
          {t(pages.length > 1 ? 'readerClipAll' : 'readerClip')}
        </button>
      </div> : <p className="text-xs text-ds-faint">{t('readerNoRoots')}</p>}
      {(partial || errors.length > 0) && <p className="text-xs text-amber-600">{t('readerIncomplete')}</p>}
      {notice && <p role="status" className="break-words text-xs text-ds-muted">{notice}</p>}
    </footer>}
  </>
}
