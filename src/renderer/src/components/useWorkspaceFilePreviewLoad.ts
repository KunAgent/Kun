import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import type {
  WorkspaceFileReadResult,
  WorkspaceFileTarget,
  WorkspaceImageReadResult,
  WorkspacePdfReadResult,
  WorkspacePreviewLeaseResult,
  WorkspaceTextEncoding
} from '@shared/workspace-file'
import {
  isExternalLocalImagePreviewPath,
  isWorkspaceTextBackedPreviewKind,
  workspaceFilePreviewKind
} from '../lib/workspace-text-preview'
import type { CachedTextDraft } from './workspace-file-preview-support'
import { useWorkspaceOfficePreview } from './useWorkspaceOfficePreview'

type PreviewKind = ReturnType<typeof workspaceFilePreviewKind>

/** A known-binary file only needs its head for the card and the hex view. */
const BINARY_PROBE_BYTES = 4096
const MAX_LOCAL_IMAGE_CACHE_LENGTH = 64 * 1024 * 1024

type ImageSuccess = Extract<WorkspaceImageReadResult, { ok: true }>

function imageTabKey(path: string, workspaceRoot: string): string {
  return JSON.stringify([workspaceRoot, path])
}

function rememberLocalImage(cache: Map<string, ImageSuccess>, key: string, image: ImageSuccess): void {
  cache.delete(key)
  if (image.dataUrl.length > MAX_LOCAL_IMAGE_CACHE_LENGTH) return
  let total = image.dataUrl.length
  for (const item of cache.values()) total += item.dataUrl.length
  for (const [oldKey, item] of cache) {
    if (total <= MAX_LOCAL_IMAGE_CACHE_LENGTH) break
    cache.delete(oldKey)
    total -= item.dataUrl.length
  }
  cache.set(key, image)
}

type LoadParams = {
  target: WorkspaceFileTarget | null
  openTargets: readonly WorkspaceFileTarget[]
  workspaceRoot: string
  activeTargetKey: string
  previewKind: PreviewKind
  /** Reopen text with this encoding; null detects one. */
  encoding: WorkspaceTextEncoding | null
  /** Bytes of text to read; null reads the default head. */
  maxBytes: number | null
  /** Bumped to read the same file again. */
  reloadNonce: number
  htmlRendered: boolean
  htmlScriptsEnabled: boolean
  textDraftsRef: MutableRefObject<Map<string, CachedTextDraft>>
  setSvgRendered: Dispatch<SetStateAction<boolean>>
  setHtmlRendered: Dispatch<SetStateAction<boolean>>
  setTextDraft: Dispatch<SetStateAction<string>>
  setTextSaveError: Dispatch<SetStateAction<string | null>>
  setSavingText: Dispatch<SetStateAction<boolean>>
  setEditingText: Dispatch<SetStateAction<boolean>>
  setDiskConflict: Dispatch<SetStateAction<boolean>>
}

function failure(error: unknown): { ok: false; message: string } {
  return { ok: false, message: error instanceof Error ? error.message : String(error) }
}

export function useWorkspaceFilePreviewLoad({
  target,
  openTargets,
  workspaceRoot,
  activeTargetKey,
  previewKind,
  encoding,
  maxBytes,
  reloadNonce,
  htmlRendered,
  htmlScriptsEnabled,
  textDraftsRef,
  setSvgRendered,
  setHtmlRendered,
  setTextDraft,
  setTextSaveError,
  setSavingText,
  setEditingText,
  setDiskConflict
}: LoadParams) {
  const [result, setResult] = useState<WorkspaceFileReadResult | null>(null)
  const [imageState, setImageState] = useState<{ key: string; result: WorkspaceImageReadResult } | null>(null)
  const [pdfResult, setPdfResult] = useState<WorkspacePdfReadResult | null>(null)
  const [previewLease, setPreviewLease] = useState<WorkspacePreviewLeaseResult | null>(null)
  const [loading, setLoading] = useState(false)
  const confirmLocalImageRef = useRef<(() => void) | null>(null)
  // Keep only the already-read bytes for open tabs, never a reusable permission.
  const localImagesRef = useRef(new Map<string, ImageSuccess>())
  const hasTarget = target !== null
  const targetPath = target?.path ?? ''
  const targetWorkspaceRoot = target?.workspaceRoot
  const targetLine = target?.line
  const targetColumn = target?.column
  const targetEditRequestKind = target?.editRequest?.kind
  const imageKey = imageTabKey(targetPath, targetWorkspaceRoot ?? workspaceRoot)
  const imageResult = imageState?.key === imageKey ? imageState.result : null
  const {
    officeResult,
    officeLoading,
    officeAgentEditing,
    officeRefreshError
  } = useWorkspaceOfficePreview({
    target,
    workspaceRoot,
    enabled: previewKind === 'office'
  })

  useEffect(() => {
    if (localImagesRef.current.size === 0) return
    const openKeys = new Set(openTargets.map((item) => imageTabKey(item.path, item.workspaceRoot ?? workspaceRoot)))
    if (hasTarget) openKeys.add(imageKey)
    for (const key of localImagesRef.current.keys()) {
      if (!openKeys.has(key)) localImagesRef.current.delete(key)
    }
  }, [openTargets, workspaceRoot, hasTarget, imageKey])

  useEffect(() => {
    if (!hasTarget || !targetPath) {
      setResult(null)
      setImageState(null)
      setPdfResult(null)
      setPreviewLease(null)
      setLoading(false)
      return
    }

    let cancelled = false
    setSvgRendered(true)
    setHtmlRendered(false)
    setTextSaveError(null)
    setSavingText(false)
    setEditingText(false)
    setDiskConflict(false)
    setLoading(true)
    setImageState(null)
    setPdfResult(null)
    setPreviewLease(null)
    // Keep the shown text while "load more" or a re-encode refetches the same file.
    if (maxBytes === null && encoding === null) {
      setTextDraft('')
      setResult(null)
    }

    const effectiveWorkspaceRoot = targetWorkspaceRoot ?? workspaceRoot
    const editRequest = targetEditRequestKind === 'create' ? ({ kind: 'create' } as const) : undefined
    const readTarget: WorkspaceFileTarget = {
      path: targetPath,
      workspaceRoot: effectiveWorkspaceRoot,
      ...(targetLine !== undefined ? { line: targetLine } : {}),
      ...(targetColumn !== undefined ? { column: targetColumn } : {}),
      ...(editRequest ? { editRequest } : {})
    }

    if (previewKind === 'image') {
      const setImageResult = (result: WorkspaceImageReadResult) => setImageState({ key: imageKey, result })
      const cached = localImagesRef.current.get(imageKey)
      if (cached) {
        rememberLocalImage(localImagesRef.current, imageKey, cached)
        setImageResult(cached)
        setLoading(false)
        return
      }
      const confirm = isExternalLocalImagePreviewPath(targetPath, '')
        ? window.kunGui.confirmLocalImagePreview : undefined
      const receiveImage = (next: WorkspaceImageReadResult): void => {
        if (cancelled) return
        if (!next.ok && next.code === 'outside_workspace' && confirm) {
          let confirming = false
          confirmLocalImageRef.current = () => {
            if (cancelled || confirming) return
            confirming = true
            setLoading(true)
            void confirm({ path: targetPath }).then((confirmed) => {
              if (cancelled || 'canceled' in confirmed) return
              if (confirmed.ok) rememberLocalImage(localImagesRef.current, imageKey, confirmed)
              setImageResult(confirmed)
            }).catch((error) => {
              if (!cancelled) setImageResult(failure(error))
            }).finally(() => {
              confirming = false
              if (!cancelled) setLoading(false)
            })
          }
        }
        setImageResult(next)
      }
      if (!effectiveWorkspaceRoot.trim()) {
        receiveImage({
          ok: false,
          message: 'Workspace root is required to preview images.',
          ...(confirm ? { code: 'outside_workspace' as const } : {})
        })
        setLoading(false)
      } else {
        void window.kunGui.readWorkspaceImage(readTarget)
          .then(receiveImage)
          .catch((error) => receiveImage(failure(error)))
          .finally(() => { if (!cancelled) setLoading(false) })
      }
      return () => {
        cancelled = true
        confirmLocalImageRef.current = null
      }
    }

    if (previewKind === 'pdf') {
      void window.kunGui
        .readWorkspacePdf(readTarget)
        .then((next) => {
          if (!cancelled) setPdfResult(next)
        })
        .catch((error) => {
          if (!cancelled) setPdfResult(failure(error))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
      return () => {
        cancelled = true
      }
    }

    if (previewKind === 'office') {
      setLoading(false)
      return () => {
        cancelled = true
      }
    }

    if (previewKind === 'audio' || previewKind === 'video') {
      let leaseId = ''
      void window.kunGui
        .openWorkspacePreviewResource({
          path: readTarget.path,
          workspaceRoot: readTarget.workspaceRoot ?? workspaceRoot
        })
        .then((next) => {
          if (cancelled) {
            if (next.ok) void window.kunGui.releaseWorkspacePreviewResource({ leaseId: next.leaseId })
            return
          }
          if (next.ok) leaseId = next.leaseId
          setPreviewLease(next)
        })
        .catch((error) => {
          if (!cancelled) setPreviewLease(failure(error))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
      return () => {
        cancelled = true
        if (leaseId) void window.kunGui.releaseWorkspacePreviewResource({ leaseId })
      }
    }

    const textBacked = isWorkspaceTextBackedPreviewKind(previewKind)
    void (async () => {
      const next = await window.kunGui.readWorkspaceFile({
        ...readTarget,
        ...(previewKind === 'binary' ? { maxBytes: BINARY_PROBE_BYTES } : {}),
        ...(textBacked && maxBytes !== null ? { maxBytes } : {}),
        ...(textBacked && encoding ? { encoding } : {})
      })
      if (!cancelled) {
        setResult(next)
        if (next.ok) {
          const cached = textDraftsRef.current.get(activeTargetKey)
          setTextDraft(cached?.content ?? next.content)
        }
      }
    })()
      .catch((error) => {
        if (!cancelled) setResult(failure(error))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [
    activeTargetKey,
    encoding,
    maxBytes,
    previewKind,
    reloadNonce,
    setDiskConflict,
    setEditingText,
    setHtmlRendered,
    setSavingText,
    setSvgRendered,
    setTextDraft,
    setTextSaveError,
    hasTarget,
    imageKey,
    targetColumn,
    targetEditRequestKind,
    targetLine,
    targetPath,
    targetWorkspaceRoot,
    textDraftsRef,
    workspaceRoot
  ])

  const htmlLeaseVersion = result?.ok && !result.truncated
    ? `${result.path}:${result.mtimeMs ?? ''}:${result.size}:${reloadNonce}`
    : ''

  useEffect(() => {
    if (previewKind !== 'html') return
    if (!hasTarget || !targetPath || !htmlRendered || !htmlLeaseVersion) {
      setPreviewLease(null)
      return
    }
    let cancelled = false
    let leaseId = ''
    setPreviewLease(null)
    void (async () => {
      const next = await window.kunGui.openWorkspacePreviewResource({
        path: targetPath,
        workspaceRoot: targetWorkspaceRoot ?? workspaceRoot,
        allowScripts: htmlScriptsEnabled
      })
      if (cancelled) {
        if (next.ok) void window.kunGui.releaseWorkspacePreviewResource({ leaseId: next.leaseId })
        return
      }
      if (next.ok) leaseId = next.leaseId
      setPreviewLease(next)
    })().catch((error) => {
      if (!cancelled) setPreviewLease(failure(error))
    })
    return () => {
      cancelled = true
      if (leaseId) void window.kunGui.releaseWorkspacePreviewResource({ leaseId })
    }
  }, [hasTarget, htmlLeaseVersion, htmlRendered, htmlScriptsEnabled, previewKind, targetPath, targetWorkspaceRoot, workspaceRoot])

  return {
    result,
    setResult,
    imageResult,
    confirmLocalImage: confirmLocalImageRef.current ?? undefined,
    pdfResult,
    officeResult,
    officeAgentEditing,
    officeRefreshError,
    previewLease,
    loading: previewKind === 'office' ? officeLoading : loading,
    setLoading
  }
}
