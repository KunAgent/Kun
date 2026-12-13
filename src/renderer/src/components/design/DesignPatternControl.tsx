import { useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useCodeCanvasDesignSurface } from '../../design/code-canvas-design-surface'
import { designDocumentResolvedEngine } from '../../design/design-types'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { patternCatalog, selectPatterns, type PatternChoice } from '../../design/patterns'
import { useChatStore } from '../../store/chat-store'
import { useComposerDraftText } from '../../store/composer-draft-store'
import { startPatternDirection } from './design-pattern-direction'

const modeLabels = { off: 'designPatternOff', auto: 'designPatternAuto', manual: 'designPatternManual' } as const

export function DesignPatternControl({ disabled, profileLocked, brief }: {
  disabled?: boolean
  profileLocked?: boolean
  brief?: string
}): ReactElement | null {
  const { t } = useTranslation('common')
  const draft = useComposerDraftText()
  const thread = useChatStore((s) => s.threads.find((item) => item.id === s.activeThreadId))
  const surface = useCodeCanvasDesignSurface((s) => s.surface)
  const doc = useDesignWorkspaceStore((s) => s.documents.find((item) => item.id === s.activeDocumentId))
  const choice = useDesignWorkspaceStore((s) => s.designContext.patternChoice)
  const previewOrSvg = useDesignWorkspaceStore((s) => s.designIntentMode === 'preview' ||
    s.artifacts.some((item) => item.id === s.activeArtifactId && item.kind === 'svg'))
  const submitting = useDesignWorkspaceStore((s) => s.drawingCreationSubmitting || Boolean(s.pagesRun))
  const [pending, setPending] = useState(false)
  const profile = thread?.designProfile
  const locked = Boolean(profile || profileLocked)
  const text = brief ?? draft
  const snapshot = useMemo(() => locked ? profile?.patternSnapshot
    : choice && choice.mode !== 'off' ? selectPatterns(text, choice) : undefined,
  [locked, profile, text, choice])
  const mode = locked ? snapshot?.mode ?? 'off' : choice?.mode ?? 'off'
  const blocked = disabled || pending || submitting
  if (previewOrSvg || profile?.outputMedium === 'image' || profile?.canvasEngine === 'excalidraw' ||
    (doc && designDocumentResolvedEngine(doc) === 'excalidraw') ||
    (surface && surface.threadId === thread?.id && (surface.readOnly || (surface.surfaceKind && surface.surfaceKind !== 'kun-design')))) return null

  const change = (patternChoice: PatternChoice): void => {
    if (locked || blocked) return
    useDesignWorkspaceStore.getState().updateDesignContext({ patternChoice, patternSnapshot: undefined })
  }
  const remove = (id: string): void => change(mode === 'manual'
    ? { mode: 'manual', ids: [] }
    : { mode: 'auto', excludedIds: [...(choice?.excludedIds ?? []), id] })
  const startDirection = async (): Promise<void> => {
    if (!profile || !thread || blocked) return
    setPending(true)
    try {
      await startPatternDirection(thread.id, profile)
    } catch (error) {
      useChatStore.getState().setError(error instanceof Error ? error.message : String(error))
    } finally {
      setPending(false)
    }
  }
  const label = (id: string): string => patternCatalog.find((card) => card.id === id)?.name ?? id
  const manualId = choice?.ids?.[0]
  const cards = snapshot?.cards ?? (!locked && mode === 'manual' && manualId ? [{ id: manualId }] : [])
  return (
    <details className="min-w-0 text-[12px] text-ds-muted" data-design-pattern={mode}>
      <summary className="cursor-pointer truncate rounded-lg py-1.5 font-medium text-ds-ink">
        {t('designPatternLabel')} · {t(modeLabels[mode])}{locked ? ` · ${t('designProfileLocked')}` : ''}
      </summary>
      <div className="grid max-h-56 gap-2 overflow-y-auto overscroll-contain rounded-xl border border-ds-border-muted bg-ds-surface-subtle p-2.5">
        {locked ? (
          <button type="button" disabled={blocked || !profile || doc?.id !== profile.documentTarget.documentId}
            className="text-left font-medium text-accent disabled:opacity-50" onClick={() => void startDirection()}>
            {t('designPatternNewDirection')}
          </button>
        ) : (
          <div role="group" aria-label={t('designPatternLabel')} className="flex gap-1">
            {(['auto', 'manual', 'off'] as const).map((value) => (
              <button key={value} type="button" aria-pressed={value === mode} disabled={blocked}
                className="flex-1 rounded-lg px-2 py-1.5 hover:bg-ds-hover aria-pressed:bg-accent aria-pressed:text-white disabled:opacity-50"
                onClick={() => { if (mode !== value) change({ mode: value }) }}>
                {t(modeLabels[value])}
              </button>
            ))}
          </div>
        )}
        {!locked && mode === 'manual' && (
          <select aria-label={t('designPatternChoose')} disabled={blocked} value={manualId ?? ''}
            className="w-full min-w-0 rounded-lg border border-ds-border bg-ds-card p-1.5 text-ds-ink"
            onChange={(event) => change({ mode: 'manual', ids: [event.currentTarget.value] })}>
            <option value="" disabled>{t('designPatternChoose')}</option>
            {patternCatalog.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}
          </select>
        )}
        {!locked && !snapshot && (mode === 'auto' || (mode === 'manual' && manualId)) && (
          <p role="status">{t(text.trim() ? 'designPatternNoMatch' : 'designPatternNeedBrief')}</p>
        )}
        {cards.map((card) => {
          const source = patternCatalog.find((item) => item.id === card.id && (!('revision' in card) || card.revision === item.revision))
          const name = source?.name ?? card.id
          return (
            <div key={card.id} className="grid min-w-0 gap-1 break-words">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-ds-ink">{name}</strong>
                {!locked && <button type="button" disabled={blocked} onClick={() => remove(card.id)}
                  aria-label={`${t('designPatternRemove')} ${name}`} className="shrink-0 text-accent">{t('designPatternRemove')}</button>}
              </div>
              {'reason' in card && <p>{card.reason}</p>}
              {source && <details><summary className="cursor-pointer text-accent">{t('designPatternExample')}</summary>{source.example}</details>}
            </div>
          )
        })}
        {!locked && mode === 'auto' && choice?.excludedIds?.map((id) => (
          <button type="button" key={id} disabled={blocked} className="text-left text-accent"
            onClick={() => change({ mode: 'auto', excludedIds: choice.excludedIds?.filter((item) => item !== id) })}>
            {t('designPatternRestore')} · {label(id)}
          </button>
        ))}
      </div>
    </details>
  )
}
