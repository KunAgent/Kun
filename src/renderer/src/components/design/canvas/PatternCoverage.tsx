import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '../../../store/chat-store'
import type { DesignArtifact } from '../../../design/design-types'
import { useCanvasShapeStore } from '../../../design/canvas/canvas-shape-store'
import { useCanvasInspectorStore } from '../../../design/canvas/canvas-inspector-store'
import { embeddedArtifactFile } from '../../../design/canvas/embedded-artifact-file'
import { patternCoverage, readyPatternBoards } from '../../../design/patterns/coverage'

export function PatternCoverage({ threadId, documentId, boardId, artifacts, workspaceRoot }: {
  threadId: string; documentId: string; boardId: string; artifacts: DesignArtifact[]; workspaceRoot: string
}) {
  const { t } = useTranslation('common')
  const profile = useChatStore(s => s.threads.find(thread => thread.id === threadId)?.designProfile)
  const snapshot = profile?.documentTarget.documentId === documentId && profile.documentTarget.boardArtifactId === boardId
    ? profile.patternSnapshot : undefined
  const [open, setOpen] = useState(false)
  const [sources, setSources] = useState(new Map<string, string>())
  const objects = useCanvasShapeStore(s => s.document.objects)
  const frames = useMemo(() => {
    const result = new Map<string, string>()
    if (!snapshot || !open) return result
    for (const shape of Object.values(objects)) {
      if (!shape.visible) continue
      const file = embeddedArtifactFile(shape, artifacts)
      if (file && file.path === file.artifact.relativePath) result.set(file.artifact.id, shape.id)
    }
    return result
  }, [artifacts, objects, open, snapshot])
  const ready = useMemo(() => snapshot ? readyPatternBoards(artifacts, snapshot).filter(a => frames.has(a.id)) : [], [artifacts, frames, snapshot])
  const files = JSON.stringify(ready.map(a => [a.relativePath, a.updatedAt]))
  useEffect(() => {
    if (!open || !snapshot) return
    let active = true
    setSources(new Map())
    async function load() {
      const next = new Map<string, string>()
      for (const [path] of JSON.parse(files) as string[][]) {
        if (!active) return
        const result = await window.kunGui.readWorkspaceFile({ path, workspaceRoot }).catch(() => null)
        if (result?.ok && !result.truncated) next.set(path, result.content)
      }
      if (active) setSources(next)
    }
    void load()
    return () => { active = false }
  }, [files, open, snapshot, workspaceRoot])
  const groups = useMemo(() => {
    if (!open || !snapshot) return []
    const ids = new Set(ready.map(a => a.direction?.id))
    if (!ids.size) ids.add(undefined)
    return [...ids].map(id => ({ id, findings: patternCoverage(snapshot, ready, id, sources) }))
  }, [open, snapshot, ready, sources])
  if (!snapshot) return null
  return <details className="ds-no-drag absolute right-4 top-16 z-30 max-h-[60%] max-w-[90%] overflow-auto rounded-xl border border-ds-border-muted bg-ds-main p-2 text-xs text-ds-ink shadow-md"
    open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer px-1">{t('designCheckPatterns')}</summary>
    {groups.map(({ id, findings }) => <section className="mt-2 max-w-80" key={id ?? 'single'}>
      <strong>{ready.find(a => a.direction?.id === id)?.direction?.name}</strong>
      {findings.map(({ card, check, status, artifactId }) => {
        const shapeId = artifactId && frames.get(artifactId)
        const title = ready.find(a => a.id === artifactId)?.title
        return <button type="button" key={`${card}:${check}`} disabled={!shapeId} title={title}
          className="flex w-full justify-between gap-3 rounded p-1 text-left hover:bg-ds-surface-subtle"
          onClick={() => { if (shapeId) { setOpen(false); useCanvasInspectorStore.getState().focusBoard(shapeId) } }}>
          <span className="min-w-0 break-words">{card} · {check}</span>
          <span className="shrink-0">{t(`designEvidence_${status}`)}</span>
        </button>
      })}
    </section>)}
  </details>
}
