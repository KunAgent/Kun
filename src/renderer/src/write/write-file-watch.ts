import type {
  WorkspaceFileChangePayload,
  WorkspaceFileWatchPayload,
  WorkspaceFileWatchResult,
  WorkspaceTextEncoding
} from '@shared/workspace-file'

type WriteFileWatchApi = {
  watchWorkspaceFile: (payload: WorkspaceFileWatchPayload) => Promise<WorkspaceFileWatchResult>
  unwatchWorkspaceFile: (watchId: string) => Promise<boolean>
  onWorkspaceFileChanged: (handler: (payload: WorkspaceFileChangePayload) => void) => () => void
}

type TextSnapshot = {
  path: string
  content?: string
  encoding?: WorkspaceTextEncoding
  size?: number
  truncated?: boolean
  message?: string
  animate: boolean
  reviewAsDiff: boolean
}

type StartWriteFileWatchOptions = {
  api: WriteFileWatchApi
  workspaceRoot: string
  path: string
  kind: 'text' | 'image'
  preferredEncoding?: WorkspaceTextEncoding
  onTextSnapshot: (snapshot: TextSnapshot) => void
  onImageChanged: (path: string) => void
  onError: (message: string) => void
}

/** A watcher echo of an ASCII-only save is indistinguishable from UTF-8.
 * Keep the open document's legacy encoding until a new baseline proves otherwise. */
export function snapshotEncoding(
  current: WorkspaceTextEncoding | undefined, detected: WorkspaceTextEncoding | undefined, content: string
): WorkspaceTextEncoding | undefined {
  if (current && detected === 'utf-8' && !current.startsWith('utf-16') && !/[\u0080-\uffff]/.test(content)) return current
  return detected ?? current
}

export function startWriteWorkspaceFileWatch(options: StartWriteFileWatchOptions): () => void {
  let cancelled = false
  let watchId = ''

  const unwatch = (id: string): void => {
    void options.api.unwatchWorkspaceFile(id).catch(() => undefined)
  }

  const handleTextSnapshot = (
    snapshot: Omit<TextSnapshot, 'animate' | 'reviewAsDiff'> & { animate?: boolean }
  ): void => {
    const animate = snapshot.animate ?? true
    options.onTextSnapshot({
      ...snapshot,
      animate,
      // The watcher start result is the file-open baseline. Subsequent events
      // may be assistant/external edits and should enter review unless the
      // store recognizes them as an echo from its own save queue.
      reviewAsDiff: animate
    })
  }

  const offChanged = options.api.onWorkspaceFileChanged((payload) => {
    if (!watchId || payload.watchId !== watchId) return
    if (options.kind === 'image') {
      options.onImageChanged(payload.path)
      return
    }
    if (payload.ok) {
      handleTextSnapshot({
        path: payload.path,
        content: payload.content,
        ...(payload.mode !== 'signal' && payload.encoding ? { encoding: payload.encoding } : {}),
        size: payload.size,
        truncated: payload.truncated,
        animate: true
      })
      return
    }
    handleTextSnapshot({
      path: payload.path,
      message: payload.message,
      animate: false
    })
  })

  void options.api.watchWorkspaceFile({
    path: options.path,
    workspaceRoot: options.workspaceRoot,
    ...(options.preferredEncoding ? { preferredEncoding: options.preferredEncoding } : {})
  }).then((result) => {
    if (cancelled) {
      if (result.ok) unwatch(result.watchId)
      return
    }
    if (!result.ok) {
      options.onError(result.message)
      return
    }
    watchId = result.watchId
    if (options.kind === 'image') {
      options.onImageChanged(result.path)
      return
    }
    handleTextSnapshot({
      path: result.path,
      content: result.content,
      ...(result.mode !== 'signal' && result.encoding ? { encoding: result.encoding } : {}),
      size: result.size,
      truncated: result.truncated,
      animate: false
    })
  }).catch((error) => {
    if (!cancelled) {
      options.onError(error instanceof Error ? error.message : String(error))
    }
  })

  return () => {
    cancelled = true
    offChanged()
    if (watchId) unwatch(watchId)
  }
}
