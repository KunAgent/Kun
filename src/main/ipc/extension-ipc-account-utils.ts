import {
  AccountSessionSchema,
  AuthenticationProviderDeclarationSchema,
  type ExtensionManifest
} from '@kun/extension-api'
import type { ProtectedCredentialPrompt } from '../extensions/protected-credential-surface'
import type {
  ExtensionRuntimeRequestResult
} from '../../shared/extension-ipc'
import type { RegisterExtensionIpcHandlersOptions } from './extension-ipc-handler-options'
import { isRecord, runtimeFailure, safeJsonParse } from './extension-ipc-common'

// Derive all extension-supplied copy from the selected, version-checked package.
// The workbench may select a provider, but cannot author a credential prompt.
export function providerCredentialPrompt(
  manifest: ExtensionManifest,
  request: { extensionId: string; providerId: string; authenticationProviderId?: string },
  action: 'create' | 'replace'
): ProtectedCredentialPrompt | undefined {
  const provider = manifest.contributes.modelProviders.find(({ id }) => id === request.providerId)
  if (!provider?.authenticationProviderId) return undefined
  const auth = manifest.contributes.authentication.find(({ id }) => id === provider.authenticationProviderId)
  if (auth?.type !== 'api-key' || (action === 'create' && request.authenticationProviderId !== auth.id)) {
    return undefined
  }

  // Older manifests permit arbitrary display names. Only reuse one if it is
  // also safe as a protected field label; otherwise keep the host default.
  const parsed = AuthenticationProviderDeclarationSchema.shape.secretLabel.safeParse(
    auth.secretLabel ?? auth.displayName
  )
  const label = parsed.success && parsed.data ? parsed.data : 'API key'
  const legacy = label === 'API key'
  const help = auth.helpText ? { helpText: auth.helpText } : {}
  if (action === 'replace') {
    return {
      title: legacy ? 'Replace provider API key' : 'Replace provider credential',
      message: `Enter the replacement ${label} for the selected ${provider.id} account.`,
      detail: `Extension: ${request.extensionId} · Provider: ${provider.id}. Kun replaces the protected credential atomically. The account reference and existing provider bindings stay unchanged.`,
      ...help,
      label: legacy ? 'Replacement API key' : label,
      placeholder: `Paste replacement ${label}`,
      submitLabel: legacy ? 'Replace API key' : 'Replace credential'
    }
  }
  return {
    title: 'Add provider account',
    message: `Enter ${legacy ? 'an API key' : label} for ${provider.id}.`,
    detail: `The credential will be stored by Kun and associated with ${request.extensionId}. Extension Webviews never receive it.`,
    ...help,
    label,
    placeholder: `Paste ${label}`,
    submitLabel: 'Save account'
  }
}

export async function presentProtectedAccountAuthorization(
  options: RegisterExtensionIpcHandlersOptions,
  result: ExtensionRuntimeRequestResult,
  extensionId: string,
  providerId: string
): Promise<ExtensionRuntimeRequestResult> {
  if (!result.ok) return result
  const payload = safeJsonParse(result.body)
  if (!isRecord(payload)) return invalidSession()
  const parsed = publicSession.safeParse(payload.session)
  if (!parsed.success || parsed.data.status !== 'pending' || !parsed.data.verificationUrl) {
    return redactAccountSessionInteraction(result)
  }
  const session = parsed.data
  const verificationUrl = session.verificationUrl!
  try {
    await options.credentialSurface.presentAuthorization(options.getMainWindow(), {
      title: 'Authorize provider account',
      message: `Complete authorization for ${providerId}.`,
      detail: `This protected Kun window is isolated from ${extensionId}, its Webviews, and host content scripts.`,
      verificationUrl,
      ...(session.userCode ? { userCode: session.userCode } : {}),
      ...(session.expiresAt ? { expiresAt: session.expiresAt } : {})
    })
  } catch (error) {
    await options.runtimeRequest(
      `/v1/extensions/accounts/sessions/${encodeURIComponent(session.id)}/cancel`,
      'POST',
      JSON.stringify({ extensionId })
    ).catch(() => undefined)
    options.logError?.('extension-account', 'Protected account authorization surface failed.', {
      extensionId,
      providerId,
      message: error instanceof Error ? error.message : String(error)
    })
    return runtimeFailure(
      'EXTENSION_PROTECTED_SURFACE_FAILED',
      'Kun could not present the protected account authorization window.',
      502
    )
  }
  return redactAccountSessionInteraction(result)
}

// Broker-only metadata (e.g. workspaceRoots) must not disable redaction.
const publicSession = AccountSessionSchema.strip()
const invalidSession = () => runtimeFailure('EXTENSION_ACCOUNT_SESSION_INVALID', 'Invalid account session.', 502)

export function redactAccountSessionInteraction(
  result: ExtensionRuntimeRequestResult
): ExtensionRuntimeRequestResult {
  if (!result.ok) return result
  const payload = safeJsonParse(result.body)
  if (!isRecord(payload)) return invalidSession()
  if (!('session' in payload)) return result
  const parsed = publicSession.safeParse(payload.session)
  if (!parsed.success) return invalidSession()
  const {
    verificationUrl: _verificationUrl,
    userCode: _userCode,
    ...redactedSession
  } = parsed.data
  return { ...result, body: JSON.stringify({ schemaVersion: 1, session: redactedSession }) }
}
