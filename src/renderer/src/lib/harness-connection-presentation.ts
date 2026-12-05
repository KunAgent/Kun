import type { AdeHarnessCredentialMode, AdeHarnessRow } from '@shared/ade-harnesses'
import {
  harnessRowUnavailableCode,
  harnessUnavailableLabelKey,
  harnessUnavailableNextStepKey
} from '../store/harness-store'

const credentialLabels = {
  'native-login': 'adeCredential.nativeLogin', provider: 'adeCredential.provider', 'kun-gateway': 'adeCredential.kunGateway'
} as const

export function harnessCredentialLabelKey(id: string, mode: AdeHarnessCredentialMode) {
  return id === 'cursor' && mode === 'provider' ? 'agentCenter.accounts.cursorMode' : credentialLabels[mode]
}

export function usesCursorSdk(row: AdeHarnessRow): boolean {
  return row.definition.transport === 'cursor-sdk'
}

export function harnessConnectionPresentation(row: AdeHarnessRow): {
  code: string | null
  labelKey: string | null
  nextStepKey: string | null
} {
  const code = harnessRowUnavailableCode(row)
  if (usesCursorSdk(row) && code === 'signed_out') {
    return { code, labelKey: 'agentEnablement.chooseAccount', nextStepKey: null }
  }
  return { code,
    labelKey: code ? harnessUnavailableLabelKey(code) : null,
    nextStepKey: code && code !== 'detecting' ? harnessUnavailableNextStepKey(code) : null }
}
