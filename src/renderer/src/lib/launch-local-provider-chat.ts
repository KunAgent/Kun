import { COMPOSER_FOCUS_REQUEST_EVENT } from '../components/chat/floating-composer-commands'
import { useChatStore } from '../store/chat-store'
import {
  createPromptTagAttachment,
  LOCAL_MODEL_PROVIDER_SKILL_ID,
  LOCAL_PROVIDERS_RELATIVE_DIR,
  resolveKnownDefaultWorkspaceRoot,
  type PromptTagMode
} from './prompt-tag-attachment'

export const SELECT_LOCAL_PROVIDER_SETTING_EVENT = 'kun:select-local-provider-setting'

let pendingLocalProviderSettingsKey: string | null = null

export function consumePendingLocalProviderSettingsKey(): string | null {
  const key = pendingLocalProviderSettingsKey
  pendingLocalProviderSettingsKey = null
  return key
}

export function openLocalProviderSettings(selectionKey?: string | null): void {
  const normalized = selectionKey?.trim() || null
  pendingLocalProviderSettingsKey = normalized
  useChatStore.getState().openSettings('providers')
  if (typeof window !== 'undefined' && normalized) {
    window.dispatchEvent(new CustomEvent<string>(SELECT_LOCAL_PROVIDER_SETTING_EVENT, {
      detail: normalized
    }))
  }
}

export type LaunchLocalProviderChatOptions = {
  zh?: boolean
  mode?: PromptTagMode
  extensionId?: string
  extensionDisplayName?: string
  relativeDirectory?: string
  diagnosticError?: string
}

function requestReliableComposerFocus(): void {
  if (typeof window === 'undefined') return
  const dispatch = (): void => {
    window.dispatchEvent(new Event(COMPOSER_FOCUS_REQUEST_EVENT))
  }
  window.setTimeout(dispatch, 0)
  if (typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const active = typeof document !== 'undefined' ? document.activeElement : null
        if (!(active instanceof HTMLTextAreaElement)) dispatch()
      }, 90)
    })
  }
}

/**
 * Closes Settings, lands on a fresh chat in Kun's default workspace
 * (`~/.kun/default_workspace`), switches the composer back to Kun Agent so the
 * bundled skill can activate, attaches the `local-model-provider` prompt tag
 * chip to the composer, and focuses the input.
 */
export async function launchLocalProviderChat(
  options: LaunchLocalProviderChatOptions = {}
): Promise<boolean> {
  const zh = options.zh !== false
  const mode: PromptTagMode = options.mode ?? 'create'
  const store = useChatStore.getState()
  store.closeSettings()

  const defaultRoot = resolveKnownDefaultWorkspaceRoot({
    workspaceRoot: store.workspaceRoot,
    codeWorkspaceRoots: store.codeWorkspaceRoots
  })

  let targetWorkspace = defaultRoot
  let workspaceSwitchFailed = false
  if (store.runtimeConnection === 'ready') {
    const selected = await store.selectWorkspaceRoot(defaultRoot)
    if (selected) {
      targetWorkspace = selected
    } else {
      workspaceSwitchFailed = true
    }
  }
  const latest = useChatStore.getState()
  if (latest.activeThreadId) {
    latest.clearActiveThreadSelection()
  }
  if (latest.route !== 'chat') {
    latest.setRoute('chat')
  }
  if (
    latest.composerHarnessId &&
    latest.composerHarnessId !== 'kun' &&
    typeof latest.setComposerHarness === 'function'
  ) {
    latest.setComposerHarness('kun', '')
  }
  if (workspaceSwitchFailed && !useChatStore.getState().error && typeof latest.setError === 'function') {
    latest.setError(
      zh
        ? '未能自动切换到默认目录 ~/.kun/default_workspace，请在输入框上方确认或选择工作目录。'
        : 'Could not switch to ~/.kun/default_workspace automatically. Please select a workspace directory above the composer.'
    )
  }

  const effectiveWorkspace = useChatStore.getState().workspaceRoot?.trim() || targetWorkspace
  const editName = options.extensionDisplayName?.trim() || options.extensionId?.trim()
  const diagnosticError = options.diagnosticError?.trim() || undefined
  const targetDir = options.relativeDirectory?.trim() || undefined

  const label = mode === 'troubleshoot' && editName
    ? (zh ? `排查本地供应商 · ${editName}` : `Fix Local Provider · ${editName}`)
    : mode === 'edit' && editName
      ? (zh ? `编辑本地供应商 · ${editName}` : `Edit Local Provider · ${editName}`)
      : (zh ? '接入本地模型供应商' : 'Add Local Model Provider')

  const summary = mode === 'troubleshoot' && editName
    ? (zh
        ? `定位 ${targetDir ?? editName} 的报错，直接补充现象或直接发送让 Kun 修复`
        : `Diagnose ${targetDir ?? editName}. Add details or send now to let Kun fix it.`)
    : mode === 'edit' && targetDir
      ? (zh
          ? `在默认目录 ${targetDir} 中继续修改本地扩展包`
          : `Update local provider extension in ${targetDir}`)
      : (zh
          ? `默认目录 · 在 ${LOCAL_PROVIDERS_RELATIVE_DIR}/ 下生成本地扩展包，输入你的需求或粘贴接口说明即可`
          : `Default workspace · Creates a local extension under ${LOCAL_PROVIDERS_RELATIVE_DIR}/. Describe your provider or paste API docs.`)

  const instructionsHint = mode === 'troubleshoot' && editName
    ? (zh
        ? `发送后自动激活 /skill:${LOCAL_MODEL_PROVIDER_SKILL_ID}，结合附带的错误诊断检查并修复 ${editName}。`
        : `Sending activates /skill:${LOCAL_MODEL_PROVIDER_SKILL_ID} with the attached diagnostic to fix ${editName}.`)
    : mode === 'edit' && editName
      ? (zh
          ? `发送后自动激活 /skill:${LOCAL_MODEL_PROVIDER_SKILL_ID}，定位并修改已有本地扩展 ${editName}（kun-extension.json + extension.mjs）。`
          : `Sending activates /skill:${LOCAL_MODEL_PROVIDER_SKILL_ID} to update ${editName} (kun-extension.json + extension.mjs).`)
      : (zh
          ? `发送后自动激活 /skill:${LOCAL_MODEL_PROVIDER_SKILL_ID}，生成 kun-extension.json 与零构建 extension.mjs。`
          : `Sending activates /skill:${LOCAL_MODEL_PROVIDER_SKILL_ID} to scaffold kun-extension.json and zero-build extension.mjs.`)

  const securityNote = zh
    ? '仅本机生效 · 不在代码中硬编码密钥 · 安装与鉴权均在「设置 → 模型供应商」受保护审核'
    : 'Local only · Never hardcodes secrets · Review, install & auth happen in Settings → Model Providers'

  const attachment = await createPromptTagAttachment({
    workspaceRoot: effectiveWorkspace,
    threadId: null,
    draft: {
      skillId: LOCAL_MODEL_PROVIDER_SKILL_ID,
      label,
      summary,
      instructionsHint,
      securityNote,
      mode,
      ...(options.extensionId ? { targetExtensionId: options.extensionId } : {}),
      ...(targetDir ? { targetDirectoryName: targetDir } : {}),
      ...(editName ? { targetDisplayName: editName } : {}),
      ...(diagnosticError ? { diagnosticError } : {})
    }
  })

  useChatStore.getState().attachComposerContext({
    workspaceRoot: effectiveWorkspace,
    attachment
  })

  requestReliableComposerFocus()
  return true
}
