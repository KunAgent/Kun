import {
  HarnessAccountsSchema,
  type CreateHarnessAccount,
  type EditHarnessAccount,
  type HarnessAccounts,
  type ManagedHarnessAccountId
} from '../../../../kun/src/contracts/harness-accounts'
import { KUN_HARNESSES_PATH } from '@shared/kun-endpoints'
import { runtimeErrorToError } from '@shared/runtime-error'
import { readRuntimeError, readRuntimeJson } from './kun-runtime-services'
import { rendererRuntimeClient } from './runtime-client'

export function harnessAccountsClient(harnessId: ManagedHarnessAccountId) {
  const collection = `${KUN_HARNESSES_PATH}/${encodeURIComponent(harnessId)}/accounts`
  const entry = (id: string): string => `${collection}/${encodeURIComponent(id)}`
  const send = async (path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', input?: object): Promise<HarnessAccounts> => {
    const response = await rendererRuntimeClient.runtimeRequest(path, method, input ? JSON.stringify(input) : undefined)
    if (!response.ok) throw runtimeErrorToError(readRuntimeError(response.body, 'Agent account operation failed'))
    return HarnessAccountsSchema.parse(readRuntimeJson(response.body, 'Invalid Agent account response'))
  }
  return {
    list: () => send(collection, 'GET'),
    modelDetails: (id: string) => send(`${entry(id)}/models`, 'GET'),
    create: (input: CreateHarnessAccount) => send(collection, 'POST', input),
    update: (id: string, input: EditHarnessAccount) => send(entry(id), 'PATCH', input),
    remove: (id: string, revision: number) => send(`${entry(id)}?expected_revision=${revision}`, 'DELETE'),
    refreshModels: (id: string, revision: number) => send(`${entry(id)}/models?expected_revision=${revision}`, 'POST', {})
  }
}
