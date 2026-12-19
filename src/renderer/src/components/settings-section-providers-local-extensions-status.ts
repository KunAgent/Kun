import type { InstalledLocalProviderExtension } from './settings-section-providers-local-extensions'
import { boundedPlainText } from '../extensions/safe-text'

type Copy = (zh: string, en: string) => string

export function errorDetail(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  const message = error instanceof Error ? error.message : String(error)
  return boundedPlainText(code ? `${code}: ${message}` : message, 2000)
}

export function needsReview(detail: string): boolean {
  return /permission[_ -]?(consent[_ -]?required|review|escalation|changes?|required)|permissions[_ -]?(changed|required)|new permissions|permission grant must exactly match|新增权限/i.test(detail)
}

export function localErrorMessage(detail: string, copy: Copy): string {
  if (/consent_denied|cancelled|canceled/i.test(detail)) return copy('已取消授权。', 'Authorization cancelled.')
  if (needsReview(detail)) return copy('扩展申请了新权限，请审核后再继续。', 'Review the requested permissions to continue.')
  if (/workspace[_ -]?(untrusted|not trusted)/i.test(detail)) return copy('当前工作区尚未信任此扩展。', 'This workspace has not trusted the extension.')
  if (/permission|forbidden|access denied/i.test(detail)) return copy('扩展权限不足，请检查授权。', 'Check extension permissions.')
  if (/Extension-owned resource was not found|not[-_ ]registered|registration|provider-unavailable|provider_not_found/i.test(detail)) return copy('扩展尚未完成模型供应商注册，请点击「热重载」或检查扩展入口代码。', 'Provider registration failed. Check the extension entrypoint.')
  if (/timeout|timed out/i.test(detail)) return copy('扩展响应超时，请重试。', 'Extension timed out. Retry.')
  if (/econn|connect_failed|fetch failed|network/i.test(detail)) return copy('无法连接供应商，请检查服务地址和网络。', 'Check the provider address and network.')
  if (/incompatible/i.test(detail)) return copy('扩展与当前版本不兼容。', 'Incompatible extension version.')
  if (/module|enoent|entrypoint/i.test(detail)) return copy('无法加载扩展入口或依赖，请检查文件。', 'Check the extension entrypoint and dependencies.')
  if (/manifest|reserved publisher/i.test(detail)) return copy('扩展清单无效，请检查声明。', 'Invalid extension manifest.')
  if (/activat|host|crash/i.test(detail)) return copy('扩展激活失败，请重试或在对话中修复。', 'Activation failed. Retry or fix in chat.')
  return copy('扩展操作失败，请查看技术详情。', 'Extension operation failed. See technical details.')
}

export function localProviderStatus(item: InstalledLocalProviderExtension, copy: Copy, busyKey?: string | null) {
  const { entry, diagnostic, catalogEntries, registration, actionError } = item
  const reason = (value: string) => catalogEntries.some((provider) => provider.unavailableReason === value)
  // Host health can retain a previous failure until the healthy-reset timer fires.
  const active = diagnostic?.active && diagnostic.lifecycleState === 'active' &&
    (!diagnostic.version || diagnostic.version === item.version.version)
  const error = active ? undefined : diagnostic?.lastError
  const hostError = error && [error.code, error.message].filter(Boolean).join(': ')
  const detail = actionError || hostError || registration?.error || catalogEntries.find((p) => p.discoveryError)?.discoveryError
  const status = <K extends string, T extends 'muted' | 'warning' | 'success' | 'error'>(
    kind: K, tone: T, label: string, message: string, technical?: string
  ) => ({ kind, tone, label, message, technical })
  if (busyKey === `reload:${entry.id}` || (busyKey === `enable:${entry.id}` && !item.enabled) || diagnostic?.lifecycleState === 'activating') {
    return status('activating', 'muted', copy('激活中', 'Activating'), copy('正在激活扩展并注册模型供应商…', 'Activating the extension and registering providers…'))
  }
  if (needsReview(detail || '') || item.version.requestedPermissions.some((p) => !item.version.grantedPermissions.includes(p))) {
    return status('review', 'warning', copy('待审核', 'Review required'), copy('扩展申请了新权限，审核后才能继续。', 'Review new permissions to continue.'), detail)
  }
  if (entry.workspaceTrusted === false || reason('workspace-untrusted')) {
    return status('trust', 'warning', copy('待信任', 'Trust required'), copy('当前工作区尚未信任此扩展，本地扩展暂未运行。', 'Trust this extension in the current workspace first.'))
  }
  if (!item.enabled || reason('extension-disabled')) return status('disabled', 'muted', copy('已禁用', 'Disabled'), copy('请先启用扩展。', 'Enable this extension first.'))
  if (reason('permissions-required')) return status('permissions', 'warning', copy('待授权', 'Permissions required'), copy('请在权限中授予供应商和账号所需权限。', 'Grant provider and account permissions.'))
  const failure = detail || (reason('extension-incompatible') && 'extension-incompatible') ||
    (reason('provider-unavailable') && 'provider-unavailable') ||
    (diagnostic?.circuitOpen || ['failed', 'crashed', 'stopped'].includes(diagnostic?.lifecycleState ?? '') ? 'activation failed' : '')
  if (failure) return status('failed', 'error', copy('激活失败', 'Activation failed'), localErrorMessage(failure, copy), failure)
  if (!active) {
    return status('inactive', 'warning', copy('未激活', 'Not active'), copy('尚未确认扩展激活，请重试。', 'Activation not confirmed. Retry.'))
  }
  if (item.hasValidBinding && registration?.ready !== false) return status('ready', 'success', copy('运行中', 'Running'), copy('已就绪，可在对话模型列表中选择已绑定的模型。', 'Choose the bound model in the chat model picker.'))
  if (!catalogEntries.some((p) => p.accounts.some((a) => a.status === 'connected'))) return status('account', 'success', copy('运行中', 'Running'), copy('扩展已启用，请添加账号并绑定模型。', 'Connect a provider account.'))
  return status('binding', 'success', copy('运行中', 'Running'), copy('账号已连接，请选择模型并保存绑定。', 'Select a model and save the binding.'))
}
