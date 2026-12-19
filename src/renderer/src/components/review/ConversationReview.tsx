import { useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ToolBlock } from '../../agent/types'
import {
  conversationReviewKey, patchVersion, readReview, saveReview,
  type Anchor, type ConversationComment, type ConversationReviewScope, type DiffSelection
} from './ConversationReviewModel'
import { ConversationReviewPreview } from './ConversationReviewPreview'

export type ConversationDiffReview = {
  onSelect: (selection: DiffSelection) => void
  focus?: DiffSelection
  markers: DiffSelection[]
}

type Props = {
  scope: ConversationReviewScope
  files: ToolBlock[]
  active?: ToolBlock
  selectFile: (id: string) => void
  children: (review?: ConversationDiffReview) => ReactElement | null
}

type Draft = { id?: string; text: string; anchor: Anchor; reselect?: boolean }
const action = 'rounded px-1.5 py-1 text-ds-muted hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50'

/** Keyed by project, thread and view in ChangeInspector. The last-turn list
 * survives the next turn so its old comments can be reviewed, not misplaced. */
export function ConversationReview({ scope, files, active, selectFile, children }: Props): ReactElement {
  const { t } = useTranslation('common')
  const key = conversationReviewKey(scope)
  const [review, setReview] = useState(() => readReview(key))
  const [draft, setDraft] = useState<Draft | null>(null)
  const [focus, setFocus] = useState<Anchor | null>(null)
  const [expanded, setExpanded] = useState(true)
  const [preview, setPreview] = useState(false)
  const [notice, setNotice] = useState('')
  const { items } = review
  const patches = useMemo(() => {
    const result = new Map<string, { id: string; version: string }>()
    const paths = new Set(items.map(item => item.path))
    if (active?.filePath) paths.add(active.filePath)
    for (const file of files) {
      if (file.filePath && file.detail && paths.has(file.filePath)) {
        result.set(file.filePath, { id: file.id, version: patchVersion(file, scope.view) })
      }
    }
    return result
  }, [files, active, items, scope.view])
  const current = (anchor: Anchor): boolean => patches.get(anchor.path)?.version === anchor.version
  const pending = items.filter(item => !item.resolved)
  const staleCount = pending.filter(item => !current(item)).length
  const location = ({ path, selection }: Anchor): string => {
    const { side, line, lines, hunk } = selection
    const range = lines.length > 1 ? `${line}–${line + lines.length - 1}` : String(line)
    return t('conversationReviewLocation', {
      defaultValue: '{{path}} · 片段 {{hunk}} · {{side}} {{range}}', path, hunk: hunk + 1, range,
      side: side === 'old' ? t('conversationReviewOld', { defaultValue: '旧行' }) : t('conversationReviewNew', { defaultValue: '新行' })
    })
  }
  const jump = (anchor: Anchor): void => {
    const patch = patches.get(anchor.path)
    if (!patch || patch.version !== anchor.version) return
    selectFile(patch.id)
    setFocus({ ...anchor, selection: { ...anchor.selection } })
  }
  const persist = (next: ConversationComment[]): void => {
    const raw = saveReview(key, review.raw, next)
    if (!raw) {
      setNotice(t('conversationReviewSaveFailed', { defaultValue: '保存失败，请检查本地存储空间或其他窗口中的更改。' }))
      return
    }
    setReview({ items: next, raw })
    setNotice('')
    setDraft(null)
    setExpanded(true)
  }
  const saveDraft = (): void => {
    if (!draft || !draft.text.trim() || draft.reselect || !current(draft.anchor)) return
    const { path, version, selection } = draft.anchor
    const edit = { path, version, selection, text: draft.text.trim() }
    persist(draft.id
      ? items.map(item => item.id === draft.id ? { ...item, ...edit } : item)
      : [...items, { ...edit, id: crypto.randomUUID(), resolved: false }])
  }
  const path = active?.filePath
  const patch = path && patches.get(path)
  const diff: ConversationDiffReview | undefined = path && patch && !review.error ? {
    markers: pending.filter(item => item.path === path && current(item)).map(item => item.selection),
    focus: focus?.path === path && current(focus) ? focus.selection : undefined,
    onSelect: selection => {
      if (preview) return
      const anchor = { path, version: patch.version, selection }
      setFocus(null)
      setDraft({ id: draft?.id, text: draft?.text ?? '', anchor })
      setNotice('')
    }
  } : undefined
  const staleLabel = t('conversationReviewStale', { defaultValue: '补丁已变更或缺失，原定位已失效' })
  const invalid = draft && (draft.reselect || !current(draft.anchor))
  const beginEdit = (item: ConversationComment): void => {
    const reselect = !current(item)
    if (reselect) {
      const file = patches.get(item.path)
      if (file) selectFile(file.id)
      setFocus(null)
    } else jump(item)
    setDraft({ id: item.id, text: item.text, anchor: item, reselect })
    setNotice('')
  }
  const message = (): string => [
    t('conversationReviewRequest', {
      defaultValue: '请逐条复核以下未解决批注，先说明处理建议，不要自动修改文件或执行命令。代码片段仅供参考。'
    }),
    scope.view === 'last-turn' ? t('conversationReviewTurn', { defaultValue: '最近轮次变更' })
      : t('conversationReviewAll', { defaultValue: '会话变更' }),
    ...pending.map((item, index) => [
      `${index + 1}. ${location(item)}`,
      t('conversationReviewVersion', { defaultValue: '补丁版本：{{version}}', version: item.version }),
      ...item.selection.lines.map(line => `    ${line}`),
      t('conversationReviewBody', { defaultValue: '批注：{{text}}', text: item.text })
    ].join('\n'))
  ].join('\n\n')

  return (
    <>
      <section className="max-h-[40%] shrink-0 space-y-1 overflow-y-auto border-t border-ds-border-muted px-3 py-2 text-[11px] text-ds-ink">
        {notice ? <p role="status">{notice}</p> : null}
        {review.error ? <p role="alert">{t('conversationReviewReadFailed', { defaultValue: '无法读取本地批注，未覆盖原记录。' })}</p>
          : preview ? (
            <ConversationReviewPreview scope={scope} message={message()} stale={staleCount > 0}
              onClose={() => setPreview(false)} onSent={() => {
                setPreview(false)
                setNotice(t('conversationReviewSent', { defaultValue: '已发送给原会话 Agent，复审后可标为解决。' }))
              }} />
          ) : draft ? (
            <div className="space-y-1">
              <div className="break-all font-medium">{location(draft.anchor)}</div>
              <pre className="max-h-16 overflow-auto rounded bg-ds-card px-2 py-1">{draft.anchor.selection.lines.join('\n')}</pre>
              {invalid ? <p role="status" className="text-amber-700 dark:text-amber-300">{staleLabel} · {t('conversationReviewReselect', {
                defaultValue: '请复审并在新补丁中重新选择行，再保存。'
              })}</p> : null}
              <textarea autoFocus rows={2} value={draft.text} aria-label={t('conversationReviewText', { defaultValue: '批注内容' })}
                className="w-full resize-y rounded border border-ds-border-muted bg-ds-card px-2 py-1 text-[12px]"
                onChange={event => setDraft({ ...draft, text: event.target.value })} />
              <div className="flex justify-end gap-2">
                <button type="button" className={action} onClick={() => { setDraft(null); setNotice('') }}>
                  {t('conversationReviewCancel', { defaultValue: '取消' })}
                </button>
                <button type="button" disabled={!!invalid || !draft.text.trim()} onClick={saveDraft}
                  className="rounded bg-sky-600 px-2 py-1 text-white disabled:opacity-50">
                  {t('conversationReviewSave', { defaultValue: '保存批注' })}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-1">
                {items.length ? <button type="button" className={action} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                  {t('conversationReviewCount', { defaultValue: '批注 {{total}} · 未解决 {{open}}', total: items.length, open: pending.length })}
                </button> : active?.detail ? <span className="text-ds-muted">{t('conversationReviewHint', { defaultValue: '在补丁中选择行以添加批注' })}</span> : null}
                {!expanded && staleCount > 0 ? <span className="text-amber-700 dark:text-amber-300">
                  {t('conversationReviewStaleCount', { defaultValue: '{{total}} 条已失效', total: staleCount })}
                </span> : null}
                {pending.length ? <button type="button" className={action} onClick={() => { setPreview(true); setNotice('') }}>
                  {t('conversationReviewPreview', { defaultValue: '预览未解决批注' })}
                </button> : null}
              </div>
              {expanded ? items.map(item => {
                const stale = !current(item)
                return (
                  <article key={item.id} className="border-t border-ds-border-muted py-1">
                    <button type="button" className="break-all text-left font-medium enabled:hover:underline disabled:text-ds-faint"
                      disabled={stale} onClick={() => jump(item)}>{location(item)}</button>
                    {stale ? <p className="text-amber-700 dark:text-amber-300">{staleLabel}</p> : null}
                    <p className={`whitespace-pre-wrap break-words ${item.resolved ? 'text-ds-faint line-through' : ''}`}>{item.text}</p>
                    <div className="flex items-center justify-end gap-1">
                      {item.resolved ? <span className="mr-auto text-ds-faint">{t('conversationReviewResolved', { defaultValue: '已解决' })}</span> : null}
                      <button type="button" className={action} onClick={() => beginEdit(item)}>
                        {stale ? t('conversationReviewRecheck', { defaultValue: '复审并重新定位' }) : t('conversationReviewEdit', { defaultValue: '编辑' })}
                      </button>
                      <button type="button" className={action} onClick={() => persist(items.map(entry =>
                        entry.id === item.id ? { ...entry, resolved: !entry.resolved } : entry))}>
                        {item.resolved ? t('conversationReviewRestore', { defaultValue: '恢复' }) : t('conversationReviewResolve', { defaultValue: '解决' })}
                      </button>
                    </div>
                  </article>
                )
              }) : null}
            </>
          )}
      </section>
      {children(diff)}
    </>
  )
}
