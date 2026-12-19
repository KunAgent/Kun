import type { ReactElement } from 'react'
import type { ExtensionProviderCatalogEntry } from './extension-workbench-client'
import { boundedPlainText } from './safe-text'

type Copy = (zh: string, en: string) => string

export function bindingReady(entry: ExtensionProviderCatalogEntry): boolean {
  const { binding } = entry
  return Boolean(entry.selectable && binding?.valid &&
    entry.accounts.some((account) => account.id === binding.accountId && account.status === 'connected') &&
    entry.models.some((model) => model.id === binding.modelId))
}

export function missingRegistration(detail: string): boolean {
  return /Extension-owned resource was not found|provider[-_ ](?:unavailable|not[-_ ]registered)|provider[^\n]{0,160}(?:not registered|not found|is unavailable|registration missing)|未注册.*提供|提供.*未注册/i.test(detail)
}

function summary(detail: string, copy: Copy, fallback: string): string {
  switch (detail) {
    case 'extension-disabled': return copy('请先启用扩展。', 'Enable the extension first.')
    case 'workspace-untrusted': return copy('当前工作区尚未受信任。', 'The workspace is not trusted.')
    case 'extension-incompatible': return copy('扩展与当前版本不兼容。', 'This extension is incompatible.')
    case 'permissions-required': return copy('请先授予扩展所需权限。', 'Grant the required permissions first.')
    case 'account-required': return copy('请先连接账号。', 'Connect an account first.')
  }
  if (missingRegistration(detail)) return copy('模型服务尚未注册或暂不可用，请重新加载扩展。', 'Model service is not registered or unavailable. Reload the extension.')
  if (/timeout|timed out/i.test(detail)) return copy('请求超时，请重试。', 'Request timed out. Try again.')
  if (/cancelled|canceled/i.test(detail)) return copy('操作已取消。', 'Operation cancelled.')
  return fallback
}

export function AccountFeedback({ detail, copy, fallback }: {
  detail: string
  copy: Copy
  fallback: string
}): ReactElement {
  return (
    <div className="mt-1 break-words text-[10px] leading-4">
      {summary(detail, copy, fallback)}
      <details key={detail}>
        <summary className="cursor-pointer">{copy('技术详情', 'Technical details')}</summary>
        <pre className="whitespace-pre-wrap break-all">{boundedPlainText(detail, 4_096)}</pre>
      </details>
    </div>
  )
}
