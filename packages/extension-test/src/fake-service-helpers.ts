import {
  ExtensionApiError,
  JsonObjectSchema,
  type AgentRun,
  type JobSnapshot,
  type JsonValue
} from '@kun/extension-api'
import { createHash } from 'node:crypto'

export function storagePermission(params: JsonValue | undefined): string {
  return JsonObjectSchema.parse(params).scope === 'global' ? 'storage.global' : 'storage.workspace'
}

export function notFound(message: string, operation: string): ExtensionApiError {
  return new ExtensionApiError({
    code: 'NOT_FOUND',
    message,
    operation,
    retryable: false
  })
}

export function isTerminal(state: AgentRun['state']): boolean {
  return ['completed', 'failed', 'cancelled', 'budget-exhausted'].includes(state)
}

export function isTerminalJob(state: JobSnapshot['state']): boolean {
  return ['completed', 'failed', 'cancelled', 'interrupted'].includes(state)
}

export function unavailable(operation: string): ExtensionApiError {
  return new ExtensionApiError({
    code: 'HOST_UNAVAILABLE',
    message: 'Fake media executables are unavailable',
    operation,
    retryable: true
  })
}
