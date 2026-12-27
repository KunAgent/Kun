import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { Excalidraw, exportToBlob, exportToSvg } from '@excalidraw/excalidraw'
import type { App } from '@modelcontextprotocol/ext-apps'
import { CanvasPlayer } from './CanvasPlayer'
import { canvasRecord } from '../shared/canvas-element-input'
import { describeElements, prepareScene, sceneSignature, type StoredBoard } from './canvas-scene'

type ExcalidrawApi = Parameters<NonNullable<Parameters<typeof Excalidraw>[0]['excalidrawAPI']>>[0]
type SaveResult = 'saved' | 'conflict' | 'saveError' | 'unchanged'
type Status = 'idle' | 'loading' | 'saving' | 'loadError' | Exclude<SaveResult, 'unchanged'>
export type ToolResult = { structuredContent?: unknown }

const STRINGS = {
  en: {
    empty: 'Ask Kun to draw something, or start drawing here.',
    loading: 'Loading…', saving: 'Saving…', saved: 'Saved', conflict: 'Updated elsewhere, reloaded',
    loadError: 'Could not load canvas', saveError: 'Could not save',
    reference: 'Reference selection', referenceAll: 'Reference canvas', png: 'Export PNG', svg: 'Export SVG',
    referenced: 'Added to the next message'
  },
  zh: {
    empty: '让 Kun 画点什么，或者直接在这里开始绘制。',
    loading: '加载中…', saving: '保存中…', saved: '已保存', conflict: '已在别处更新，已重新加载',
    loadError: '画布加载失败', saveError: '保存失败',
    reference: '引用选区到对话', referenceAll: '引用整张画布', png: '导出 PNG', svg: '导出 SVG',
    referenced: '已加入下一条消息'
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

function structured<T>(result: { structuredContent?: unknown; isError?: boolean }): T | null {
  return !result.isError && result.structuredContent && typeof result.structuredContent === 'object'
    ? result.structuredContent as T
    : null
}

export function CanvasEditor({
  app,
  subscribeToolResult
}: {
  app: App
  subscribeToolResult: (listener: (result: ToolResult) => void) => () => void
}): ReactElement {
  const [api, setApi] = useState<ExcalidrawApi | null>(null)
  const [theme, setTheme] = useState<'light' | 'dark'>(app.getHostContext()?.theme === 'dark' ? 'dark' : 'light')
  const locale = (app.getHostContext()?.locale ?? navigator.language).toLowerCase().startsWith('zh') ? 'zh' : 'en'
  const text = STRINGS[locale]
  const [status, setStatus] = useState<Status>('idle')
  const [title, setTitle] = useState('')
  const [animation, setAnimation] = useState<StoredBoard['animation']>()
  const [presenting, setPresenting] = useState(false)
  const [hasContent, setHasContent] = useState(false)
  const [selectedCount, setSelectedCount] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const boardRef = useRef<{ boardId: string; revision: number; title: string } | null>(null)
  const scheduleSaveRef = useRef<((signature: string) => void) | null>(null)

  useEffect(() => {
    if (!api) return
    const editor = api
    let active = true
    let loadSequence = 0
    let loading = false
    let saveTimer: number | undefined
    let inFlightSave: Promise<SaveResult> | undefined
    let savedSignature = ''

    function clearSaveTimer(): void {
      window.clearTimeout(saveTimer)
      saveTimer = undefined
    }

    function commit(): Promise<SaveResult> {
      if (inFlightSave) return inFlightSave
      const board = boardRef.current
      if (!board) return Promise.resolve('unchanged')
      inFlightSave = (async (): Promise<SaveResult> => {
        try {
          const elements = editor.getSceneElementsIncludingDeleted()
          const signature = sceneSignature(elements)
          if (signature === savedSignature) return 'unchanged'
          if (!loading) setStatus('saving')
          const result = await app.callServerTool({
            name: 'canvas_commit',
            arguments: {
              boardId: board.boardId,
              expectedRevision: board.revision,
              elements: elements.filter((element) => !element.isDeleted),
              appState: { viewBackgroundColor: editor.getAppState().viewBackgroundColor },
              files: editor.getFiles()
            }
          })
          const saved = structured<{ revision?: number }>(result)
          if (typeof saved?.revision === 'number') {
            if (active && boardRef.current === board) {
              board.revision = saved.revision
              savedSignature = signature
            }
            return 'saved'
          }
          return canvasRecord(result.structuredContent)?.code === 'conflict' ? 'conflict' : 'saveError'
        } catch {
          return 'saveError'
        }
      })().finally(() => { inFlightSave = undefined })
      return inFlightSave
    }

    function saveChanges(): void {
      const board = boardRef.current
      if (!active || loading || inFlightSave || !board) return
      const sequence = loadSequence
      void commit().then((result) => {
        if (!active || sequence !== loadSequence || result === 'unchanged') return
        if (result === 'conflict') {
          void loadBoard(board.boardId, 'conflict')
          return
        }
        setStatus(result)
        if (result === 'saved') scheduleSave(sceneSignature(editor.getSceneElementsIncludingDeleted()))
      })
    }

    function scheduleSave(signature: string): void {
      if (!active || loading || inFlightSave || !boardRef.current || signature === savedSignature) return
      clearSaveTimer()
      saveTimer = window.setTimeout(saveChanges, 800)
    }

    async function loadBoard(boardId: string, loadedStatus: 'saved' | 'conflict' = 'saved', requestedRevision?: number): Promise<void> {
      const sequence = ++loadSequence
      const isCurrent = (): boolean => active && loadSequence === sequence
      loading = true
      clearSaveTimer()
      setPresenting(false)
      setStatus('loading')
      try {
        // Wait for the previous write so its revision is visible to canvas_get.
        const saveResult = await inFlightSave
        if (!isCurrent()) return
        const current = boardRef.current
        if (current?.boardId === boardId && requestedRevision !== undefined && requestedRevision <= current.revision) {
          // The save already reached this revision. Keep edits made while it was in flight.
          loading = false
          setStatus(saveResult === 'saveError' ? 'saveError' : 'saved')
          scheduleSave(sceneSignature(editor.getSceneElementsIncludingDeleted()))
          return
        }
        if (current && current.boardId !== boardId) {
          const pendingDraft = await commit()
          if (!isCurrent()) return
          if (pendingDraft === 'saveError') {
            setStatus('saveError')
            return
          }
        }
        const result = await app.callServerTool({ name: 'canvas_get', arguments: { boardId } })
        if (!isCurrent()) return
        const board = structured<{ board?: StoredBoard }>(result)?.board
        if (!board) {
          throw new Error(result.content?.find((entry) => entry.type === 'text')?.text ?? 'Canvas scene missing from the server response')
        }
        const { elements, normalized } = prepareScene(board)
        const fit = boardRef.current?.boardId !== board.boardId || editor.getSceneElements().length === 0
        // A partially applied scene must never be saved under the previous board's id.
        boardRef.current = null
        editor.updateScene({
          elements,
          ...(typeof board.appState?.viewBackgroundColor === 'string'
            ? { appState: { viewBackgroundColor: board.appState.viewBackgroundColor } }
            : {})
        })
        const files = Object.values(board.files ?? {})
        if (files.length > 0) editor.addFiles(files as Parameters<ExcalidrawApi['addFiles']>[0])
        if (fit && elements.some((element) => !element.isDeleted)) editor.scrollToContent(undefined, { fitToContent: true, animate: false })
        savedSignature = normalized ? '' : sceneSignature(editor.getSceneElementsIncludingDeleted())
        boardRef.current = { boardId: board.boardId, revision: board.revision, title: board.title }
        setAnimation(board.animation)
        setHasContent(elements.some(element => !element.isDeleted))
        setTitle(board.title)
        setStatus(loadedStatus)
      } catch (error) {
        if (isCurrent()) {
          setStatus('loadError')
          void app.sendLog({ level: 'error', data: error instanceof Error ? error.message : String(error) }).catch(() => undefined)
        }
        return
      } finally {
        if (isCurrent()) loading = false
      }
      if (savedSignature === '') saveChanges()
    }
    const onResult = (params: ToolResult): void => {
      const content = params.structuredContent as { boardId?: unknown; revision?: unknown } | undefined
      if (typeof content?.boardId !== 'string') return
      const revision = typeof content.revision === 'number' ? content.revision : undefined
      const current = boardRef.current
      if (!loading && current?.boardId === content.boardId && revision !== undefined && revision <= current.revision) return
      void loadBoard(content.boardId, 'saved', revision)
    }
    scheduleSaveRef.current = scheduleSave
    const unsubscribe = subscribeToolResult(onResult)
    const onContext = (context: { theme?: string }): void => {
      if (context.theme === 'dark' || context.theme === 'light') setTheme(context.theme)
    }
    app.addEventListener('hostcontextchanged', onContext)
    return () => {
      active = false
      clearSaveTimer()
      scheduleSaveRef.current = null
      boardRef.current = null
      unsubscribe()
      app.removeEventListener('hostcontextchanged', onContext)
    }
  }, [api, app, subscribeToolResult])

  const onChange = useCallback((elements: readonly { id: string; version: number; isDeleted?: boolean }[], appState: { selectedElementIds?: Record<string, boolean> }) => {
    setHasContent(elements.some(element => !element.isDeleted))
    setSelectedCount(Object.values(appState.selectedElementIds ?? {}).filter(Boolean).length)
    scheduleSaveRef.current?.(sceneSignature(elements))
  }, [])

  const reference = async (): Promise<void> => {
    const board = boardRef.current
    if (!api || !board) return
    const ids = Object.entries(api.getAppState().selectedElementIds ?? {}).filter(([, on]) => on).map(([id]) => id)
    const elements = describeElements(api.getSceneElements(), ids.length ? new Set(ids) : undefined)
    const scope = ids.length ? `${ids.length} selected elements` : 'the whole canvas'
    await app.updateModelContext({
      content: [{
        type: 'text',
        text: `The user referenced ${scope} on canvas "${board.title}" (boardId ${board.boardId}, revision ${board.revision}). ` +
          `Use canvas_read for full details and canvas_apply with these element ids to change them.\n${JSON.stringify(elements)}`
      }],
      structuredContent: { boardId: board.boardId, revision: board.revision, elementIds: ids, elements }
    })
    setNotice(text.referenced)
    window.setTimeout(() => setNotice(null), 1_800)
  }

  const exportImage = async (format: 'png' | 'svg'): Promise<void> => {
    if (!api) return
    const input = { elements: api.getSceneElements(), appState: { ...api.getAppState(), exportBackground: true }, files: api.getFiles() }
    const blob = format === 'png'
      ? await exportToBlob({ ...input, mimeType: 'image/png' })
      : new Blob([new XMLSerializer().serializeToString(await exportToSvg(input))], { type: 'image/svg+xml' })
    await download(blob, format).catch(() => setNotice(locale === 'zh' ? '导出未完成' : 'Export not completed'))
  }

  const download = async (blob: Blob, format: string): Promise<void> => {
    const name = `${(boardRef.current?.title || 'canvas').replace(/[\\/:*?"<>|]+/g, '-')}.${format}`
    const data = bytesToBase64(new Uint8Array(await blob.arrayBuffer()))
    const result = await app.downloadFile({
      contents: [{ type: 'resource', resource: { uri: `file:///${encodeURIComponent(name)}`, mimeType: blob.type, blob: data } }]
    }).catch(() => ({ isError: true }))
    if (result.isError) throw new Error('Download failed')
  }

  const statusText = status === 'idle' ? '' : text[status]
  const boardActionsDisabled = !boardRef.current || status === 'loading'
  return (
    <div className="kun-canvas-shell" data-theme={theme}>
      <header className="kun-canvas-toolbar" inert={presenting}>
        <span className="kun-canvas-title">{title || 'Canvas'}</span>
        <span className="kun-canvas-status" role="status">{notice ?? statusText}</span>
        <button type="button" className="kc-present" disabled={boardActionsDisabled || !hasContent} onClick={() => setPresenting(true)}>
          ▶ {locale === 'zh' ? '演示' : 'Present'}
        </button>
        <button type="button" disabled={boardActionsDisabled} onClick={() => void reference()}>
          {selectedCount > 0 ? `${text.reference} (${selectedCount})` : text.referenceAll}
        </button>
        <button type="button" disabled={boardActionsDisabled} onClick={() => void exportImage('png')}>{text.png}</button>
        <button type="button" disabled={boardActionsDisabled} onClick={() => void exportImage('svg')}>{text.svg}</button>
      </header>
      <div className="kun-canvas-stage" inert={presenting}>
        <Excalidraw
          excalidrawAPI={setApi}
          viewModeEnabled={presenting ? true : undefined}
          theme={theme}
          langCode={locale === 'zh' ? 'zh-CN' : 'en'}
          onChange={onChange}
          UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false } }}
        />
        {status === 'idle' ? <div className="kun-canvas-empty">{text.empty}</div> : null}
      </div>
      {presenting && api && <CanvasPlayer api={api} animation={animation} locale={locale} title={title}
        close={() => setPresenting(false)} download={download} />}
    </div>
  )
}
