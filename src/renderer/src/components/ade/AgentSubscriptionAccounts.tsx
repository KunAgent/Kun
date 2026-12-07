import { KeyRound, Plus, RefreshCw, UserRound } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { HarnessAccounts, ManagedHarnessAccountId } from '../../../../../kun/src/contracts/harness-accounts'
import { validateClaudeSubscriptionToken } from '@shared/claude-subscription-auth'
import { CURSOR_SUBSCRIPTION_PROVIDER_ID, getModelProviderPreset } from '@shared/model-provider-presets'
import { harnessAccountsClient } from '../../agent/kun-harness-accounts-client'
import { invalidateHarnessModels, loadHarnesses, loadHarnessProviderGroups, publishClaudeAccounts, useHarnessStore } from '../../store/harness-store'
import { settingsButtonClass } from '../settings-button'
import { SettingRow } from '../settings-controls'
import { AgentSettingsSelect, agentSettingFieldClass } from './AgentSettingsSelect'

export function useAgentSubscriptionAccounts(id: ManagedHarnessAccountId | undefined) {
  const client = useMemo(() => id ? harnessAccountsClient(id) : undefined, [id])
  const [loaded, setLoaded] = useState<{ client: NonNullable<typeof client>; snapshot: HarnessAccounts }>()
  const claudeAccounts = useHarnessStore((state) => state.claudeAccounts)
  const claudeRevision = useHarnessStore((state) => state.claudeAccountsRevision)
  const [error, setError] = useState('')
  const generation = useRef(0)
  const reload = useCallback(async () => {
    if (!client) return
    const latest = ++generation.current
    setError('')
    try {
      const snapshot = await client.list()
      if (generation.current !== latest) return
      if (id === 'claude-code') publishClaudeAccounts(snapshot)
      else setLoaded({ client, snapshot })
    } catch (cause) {
      if (generation.current === latest) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [client, id])
  useEffect(() => {
    void reload()
    return () => { generation.current += 1 }
  }, [reload])
  const snapshot = id === 'claude-code' && claudeAccounts && claudeRevision !== undefined
    ? { accounts: claudeAccounts, revision: claudeRevision } : loaded?.client === client ? loaded?.snapshot : undefined
  return { client, snapshot, error, reload,
    updated: (snapshot: HarnessAccounts) => {
      if (!client || !id) return
      generation.current += 1
      setLoaded({ client, snapshot })
      invalidateHarnessModels(id)
      if (id === 'claude-code') publishClaudeAccounts(snapshot)
      void loadHarnesses(true)
      if (id === 'cursor') void loadHarnessProviderGroups(id)
    }
  }
}

type AccountStore = ReturnType<typeof useAgentSubscriptionAccounts>
type Edit = 'add' | 'name' | 'credential'

export function AgentSubscriptionAccounts({ id, displayName, accountId, store, onSelect }: {
  id: ManagedHarnessAccountId
  displayName: string
  accountId?: string
  store: AccountStore
  onSelect: (id?: string) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const { t: tSettings } = useTranslation('settings')
  const { snapshot, client } = store
  const cursor = id === 'cursor'
  const account = snapshot?.accounts.find((entry) => entry.id === accountId)
  const [edit, setEdit] = useState<Edit>()
  const [name, setName] = useState('')
  const [credential, setCredential] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const running = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const keyUrl = cursor ? getModelProviderPreset(CURSOR_SUBSCRIPTION_PROVIDER_ID)?.apiKeyUrl : undefined
  const credentialLabel = t(cursor ? 'agentCenter.accounts.cursorKey' : 'agentCenter.accounts.claudeToken')
  const accountLabel = t('agentCenter.accounts.label')
  const clearForm = (): void => { setEdit(undefined); setName(''); setCredential('') }

  const run = async (operation: () => Promise<HarnessAccounts>, success?: (next: HarnessAccounts) => void): Promise<void> => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError('')
    try {
      const next = await operation()
      store.updated(next)
      if (mounted.current) success?.(next)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      void store.reload()
    } finally { running.current = false; setBusy(false) }
  }
  const submit = (): void => {
    if (!client || !snapshot || !edit) return
    const expectedRevision = snapshot.revision
    if (edit !== 'name' && !cursor && !validateClaudeSubscriptionToken(credential).ok) {
      setError(tSettings('claudeSubTokenInvalid'))
      return
    }
    if (edit === 'add') {
      void run(() => client.create({ expectedRevision, name, credential }), (next) => {
        clearForm()
        if (next.createdId) onSelect(next.createdId)
      })
    } else if (account) {
      const patch = edit === 'name' ? { name } : { credential }
      void run(() => client.update(account.id, { expectedRevision, ...patch }), clearForm)
    }
  }
  const remove = async (): Promise<void> => {
    if (!client || !snapshot || !account) return
    const confirmed = await window.kunGui.confirmDialog({
      message: t('agentCenter.accounts.removeConfirm', { name: account.name }),
      confirmLabel: t('agentCenter.accounts.remove'),
      cancelLabel: t('agentCenter.accounts.cancel')
    })
    if (confirmed) await run(() => client.remove(account.id, snapshot.revision), () => { clearForm(); onSelect() })
  }
  const formReady = (edit === 'credential' || Boolean(name.trim())) && (edit === 'name' || Boolean(credential.trim()))

  return <div data-agent-accounts={id} className="divide-y divide-ds-border-muted">
    <SettingRow title={accountLabel} control={<AgentSettingsSelect marker="data-agent-profile-provider" label={accountLabel}
      value={accountId ?? ''} disabled={busy} onChange={(next) => { clearForm(); setError(''); onSelect(next || undefined) }}
      options={[{ value: '', label: cursor ? t('agentEnablement.chooseAccount') : t('agentEnablement.systemAccount'), icon: <UserRound size={15} /> },
        ...(snapshot?.accounts ?? []).map((entry) => ({ value: entry.id, label: entry.name, icon: <KeyRound size={15} /> }))]} />} />
    <div className="space-y-2 px-3 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!snapshot || busy} className={settingsButtonClass({ size: 'compact' })}
          onClick={() => { setEdit('add'); setName(displayName); setCredential(''); setError('') }}>
          <Plus size={14} aria-hidden="true" />{t('agentCenter.accounts.add')}
        </button>
        {account ? <>
          <button type="button" disabled={busy} className={settingsButtonClass({ size: 'compact' })}
            onClick={() => { setEdit('name'); setName(account.name); setCredential(''); setError('') }}>{t('agentCenter.accounts.rename')}</button>
          <button type="button" disabled={busy} className={settingsButtonClass({ size: 'compact' })}
            onClick={() => { setEdit('credential'); setCredential(''); setError('') }}>{t('agentCenter.accounts.replace')}</button>
          <button type="button" disabled={busy || !client || account.credentialStatus !== 'ready'} className={settingsButtonClass({ size: 'compact' })}
            onClick={() => client && snapshot && void run(() => client.refreshModels(account.id, snapshot.revision))}>
            <RefreshCw size={13} aria-hidden="true" />{t('agentCenter.accounts.refreshModels')}
          </button>
          <button type="button" disabled={busy} className={settingsButtonClass({ size: 'compact' })}
            onClick={() => void remove().catch(() => setError(t('agentCenter.accounts.removeFailed')))}>{t('agentCenter.accounts.remove')}</button>
        </> : null}
      </div>
      {account && account.credentialStatus !== 'ready' ? <p className="text-[12px] text-ds-muted">{t('agentCenter.accounts.credentialMissing')}</p> : null}
      {edit ? <form data-agent-account-form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); submit() }}>
        {edit !== 'credential' ? <label className="grid gap-1 text-[12px] text-ds-muted">
          {t('agentCenter.accounts.name')}
          <input className={agentSettingFieldClass} value={name} disabled={busy} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </label> : null}
        {edit !== 'name' ? <label className="grid gap-1 text-[12px] text-ds-muted">
          {credentialLabel}
          <input className={agentSettingFieldClass} type="password" autoComplete="new-password" value={credential}
            disabled={busy} maxLength={64 * 1024} onChange={(event) => setCredential(event.target.value)} />
        </label> : null}
        {edit !== 'name' && keyUrl ? <button type="button" className={settingsButtonClass({ variant: 'link', className: 'justify-self-start' })}
          onClick={() => void window.kunGui.openExternal(keyUrl).catch(() => undefined)}>{tSettings('cursorSubscriptionGetApiKey')}</button> : null}
        {edit !== 'name' && !cursor ? <p className="text-[12px] text-ds-muted">{t('agentCenter.accounts.tokenHint')}</p> : null}
        <div className="flex gap-2">
          <button type="submit" disabled={busy || !formReady} className={settingsButtonClass({ size: 'compact', variant: 'primary' })}>{t('agentCenter.accounts.save')}</button>
          <button type="button" disabled={busy} className={settingsButtonClass({ size: 'compact' })} onClick={clearForm}>{t('agentCenter.accounts.cancel')}</button>
        </div>
      </form> : null}
      {error || store.error ? <p role="alert" className="text-[12px] text-ds-status-danger">{error || store.error}</p> : null}
      {store.error ? <button type="button" className={settingsButtonClass({ size: 'compact' })}
        onClick={() => void store.reload()}>{t('agentCenter.accounts.retry')}</button> : null}
    </div>
  </div>
}
