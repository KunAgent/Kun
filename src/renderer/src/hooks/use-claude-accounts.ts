import { useEffect, useState } from 'react'
import { loadClaudeAccounts, refreshClaudeAccountModels, useHarnessStore } from '../store/harness-store'

export function useClaudeAccounts(enabled: boolean) {
  const accounts = useHarnessStore((state) => state.claudeAccounts)
  useEffect(() => {
    if (enabled && !accounts) void loadClaudeAccounts()
  }, [enabled, accounts])
  return accounts
}

/** A named account has its own model list even while the CLI is signed in. */
export function useClaudeAccountModels(accountId: string | undefined) {
  const accounts = useClaudeAccounts(Boolean(accountId))
  const listError = useHarnessStore((state) => state.claudeAccountsError)
  const [request, setRequest] = useState<{ id: string; loading: boolean; error?: string }>()
  const active = request?.id === accountId ? request : undefined
  const refresh = async (): Promise<void> => {
    if (!accountId) return
    const pending = { id: accountId, loading: true }
    setRequest(pending)
    try {
      await refreshClaudeAccountModels(accountId)
      setRequest((current) => current === pending ? undefined : current)
    } catch (error) {
      setRequest((current) => current === pending ? { id: accountId, loading: false, error: String(error) } : current)
    }
  }
  return { accounts, models: accounts?.find((account) => account.id === accountId)?.models ?? [],
    loading: Boolean(accountId && ((!accounts && !listError) || active?.loading)), error: active?.error ?? listError, refresh }
}
