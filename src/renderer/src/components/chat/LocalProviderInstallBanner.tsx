import { AlertCircle, CheckCircle2, FolderOpen, Settings2, X } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type { LocalProviderExtensionCandidate } from '@shared/extension-ipc'
import { extensionWorkbenchClient } from '../../extensions/extension-workbench-client'
import { boundedPlainText } from '../../extensions/safe-text'
import { openLocalProviderSettings } from '../../lib/launch-local-provider-chat'
import {
  DEFAULT_WORKSPACE_SHORTCUT,
  LOCAL_MODEL_PROVIDER_SKILL_ID,
  LOCAL_PROVIDERS_RELATIVE_DIR
} from '../../lib/prompt-tag-attachment'
import { workspaceRootIdentityKey } from '../../lib/workspace-path'
import { useChatStore } from '../../store/chat-store'
import type { ChatBlock } from '../../agent/types'
import { activeVersionForEntry, candidateExtensionKey } from '../settings-section-providers-local-extensions'

function extractBlockSearchableText(block: ChatBlock): string {
  if (block.kind === 'user') {
    const contextText = block.meta?.composerContexts
      ?.map((ctx) => `${ctx.title} ${ctx.summary} ${JSON.stringify(ctx.reference)}`)
      .join('\n') ?? ''
    return `${block.text}\n${contextText}`
  }
  if (block.kind === 'assistant') return block.text
  if (block.kind === 'tool') return `${block.summary}\n${block.filePath ?? ''}\n${block.detail ?? ''}`
  return ''
}

export function threadRelatesToLocalProvider(blocks: readonly ChatBlock[]): boolean {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const text = extractBlockSearchableText(blocks[i]!).toLowerCase()
    if (!text) continue
    if (
      text.includes(LOCAL_MODEL_PROVIDER_SKILL_ID) ||
      text.includes(`${LOCAL_PROVIDERS_RELATIVE_DIR}/`) ||
      text.includes('kun-extension.json')
    ) {
      return true
    }
  }
  return false
}

export function selectRelevantPendingCandidate(
  candidates: readonly LocalProviderExtensionCandidate[],
  blocks: readonly ChatBlock[]
): LocalProviderExtensionCandidate | null {
  if (candidates.length === 0) return null
  const recentText = blocks
    .slice(-16)
    .map(extractBlockSearchableText)
    .join('\n')
    .toLowerCase()
  const matched = candidates.find((candidate) =>
    recentText.includes(candidate.relativeDirectory.toLowerCase()) ||
    recentText.includes(candidate.directoryName.toLowerCase()) ||
    (candidate.extensionId ? recentText.includes(candidate.extensionId.toLowerCase()) : false)
  )
  return matched ?? candidates.find((candidate) => candidate.valid) ?? candidates[0] ?? null
}

/**
 * Shown directly above the composer in Kun's default workspace after a
 * local-model-provider turn settles and an uninstalled extension candidate is
 * detected under `local-providers/`. Offers one-click navigation back to
 * Settings -> Model Providers with that candidate pre-selected.
 */
export function LocalProviderInstallBanner({
  route,
  side,
  busy,
  activeThreadId,
  workspaceRoot,
  zh
}: {
  route: string
  side?: boolean
  busy: boolean
  activeThreadId: string | null
  workspaceRoot: string
  zh: boolean
}): ReactElement | null {
  const blocks = useChatStore((state) => state.blocks)
  const [candidates, setCandidates] = useState<LocalProviderExtensionCandidate[]>([])
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)

  const inDefaultWorkspace = useMemo(
    () => Boolean(workspaceRoot.trim()) && workspaceRootIdentityKey(workspaceRoot) === DEFAULT_WORKSPACE_SHORTCUT,
    [workspaceRoot]
  )
  const relevantThread = useMemo(
    () => route === 'chat' && !side && inDefaultWorkspace && blocks.length > 0 && threadRelatesToLocalProvider(blocks),
    [blocks, inDefaultWorkspace, route, side]
  )

  useEffect(() => {
    setDismissedKey(null)
  }, [activeThreadId])

  useEffect(() => {
    if (!relevantThread || busy) return
    if (typeof window === 'undefined' || typeof window.kunGui?.extensionListLocalProviderCandidates !== 'function') {
      return
    }
    let cancelled = false
    const load = async (): Promise<void> => {
      const [candidateList, managed] = await Promise.all([
        extensionWorkbenchClient.listLocalProviderCandidates().catch(() => ({ rootDirectory: '', candidates: [] })),
        extensionWorkbenchClient.listExtensions(workspaceRoot || undefined).catch(() => [])
      ])
      if (cancelled) return
      const installedIds = new Set<string>()
      const installedPaths = new Set<string>()
      for (const entry of managed) {
        const version = activeVersionForEntry(entry)
        if (!version || (version.modelProviders?.length ?? 0) === 0) continue
        installedIds.add(entry.id)
        if (version.path) {
          installedPaths.add(version.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase())
        }
      }
      const pending = candidateList.candidates.filter((candidate) => {
        if (candidate.extensionId && installedIds.has(candidate.extensionId)) return false
        const normalizedPath = candidate.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
        return !installedPaths.has(normalizedPath)
      })
      setCandidates(pending)
    }
    void load()
    const onChanged = (): void => { void load() }
    window.addEventListener('kun:extensions-changed', onChanged)
    return () => {
      cancelled = true
      if (typeof window !== 'undefined') {
        window.removeEventListener('kun:extensions-changed', onChanged)
      }
    }
  }, [blocks.length, busy, relevantThread, workspaceRoot])

  const target = useMemo(
    () => (relevantThread && !busy ? selectRelevantPendingCandidate(candidates, blocks) : null),
    [blocks, busy, candidates, relevantThread]
  )
  const signature = target ? `${target.path}:${target.valid ? 'ok' : target.error ?? 'err'}` : null

  if (!target || !signature || dismissedKey === signature) return null

  const copy = (chinese: string, english: string): string => (zh ? chinese : english)
  const selectionKey = candidateExtensionKey(target.path)

  return (
    <div
      data-testid="local-provider-install-banner"
      role="status"
      className={`ds-no-drag mb-2 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12.5px] shadow-sm ${
        target.valid
          ? 'border-emerald-300/75 bg-emerald-50/90 text-emerald-950 dark:border-emerald-800/70 dark:bg-emerald-950/35 dark:text-emerald-100'
          : 'border-amber-300/75 bg-amber-50/90 text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/35 dark:text-amber-100'
      }`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {target.valid ? (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-300" strokeWidth={2} />
        ) : (
          <AlertCircle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" strokeWidth={2} />
        )}
        <div className="min-w-0">
          <div className="truncate font-semibold">
            {target.valid
              ? copy(`本地扩展包已就绪：${boundedPlainText(target.displayName, 80)}`, `Local extension ready: ${boundedPlainText(target.displayName, 80)}`)
              : copy(`本地扩展清单待修复：${boundedPlainText(target.displayName, 80)}`, `Local extension needs manifest fix: ${boundedPlainText(target.displayName, 80)}`)}
          </div>
          <div className="mt-0.5 truncate font-mono text-[11px] opacity-80">
            {target.relativeDirectory}/ · {target.valid
              ? copy(`${target.modelCount} 个模型 · 仅本机`, `${target.modelCount} models · local only`)
              : boundedPlainText(target.error ?? '', 120)}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="local-provider-banner-open-settings"
          onClick={() => openLocalProviderSettings(selectionKey)}
          className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[12px] font-semibold text-white transition hover:opacity-90"
        >
          <Settings2 className="h-3.5 w-3.5" strokeWidth={2} />
          {target.valid
            ? copy('前往供应商设置安装', 'Install in Provider Settings')
            : copy('前往查看诊断', 'Inspect in Settings')}
        </button>
        <button
          type="button"
          data-testid="local-provider-banner-open-dir"
          onClick={() => void extensionWorkbenchClient.openLocalProviderDirectory(target.path)}
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2 text-[11.5px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
        >
          <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.9} />
          {copy('打开目录', 'Open folder')}
        </button>
        <button
          type="button"
          aria-label={copy('关闭提示', 'Dismiss')}
          onClick={() => setDismissedKey(signature)}
          className="rounded-md p-1 text-ds-faint transition hover:bg-black/5 hover:text-ds-ink dark:hover:bg-white/10"
        >
          <X className="h-3.5 w-3.5" strokeWidth={2} />
        </button>
      </div>
    </div>
  )
}
