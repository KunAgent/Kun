import { settingsButtonClass } from './settings-button'
import { ProviderConfigurationPanel } from './provider-configuration-panel'
import {
  DEFAULT_MODEL_PROVIDER_ID,
  isLocalModelProxyPort,
  localModelProxyPort,
  localModelProxyUrl,
  type ModelProviderProfileV1
} from '@shared/app-settings'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Download,
  FilePenLine,
  ChevronDown,
  KeyRound,
  Loader2,
  PlugZap,
  Plus,
  Search,
  Server,
  Sparkles,
  Trash2
} from 'lucide-react'
import {
  useState,
  type ReactElement
} from 'react'
import {
  InlineNoticeView,
  SettingsSubTabs,
  Toggle
} from './settings-controls'
import {
  ProviderListGroup,
  StatusPill,
  providerSelectControlClass,
  textInputClass
} from './settings-section-providers-controls'
import {
  MODEL_ENDPOINT_FORMAT_LABEL_KEYS, PROVIDER_TASK_TABS,
  providerModelCount,
  type ProviderTaskTab
} from './settings-section-providers-profile'

export { sharedModelConnectionHasUsableCredential } from '../lib/provider-credential-readiness'






import { ProviderModelImportDialog } from './provider-model-import-dialog'
import { ProviderExternalImportDialog } from './provider-external-import-dialog'
import { ProviderImportLinkConfirmDialog } from './provider-import-link-confirm'
import { ProviderReliabilityPanel } from './provider-reliability-panel'
import { ProviderQuickAddPanel } from './provider-quick-add-panel'
import { ProviderAddSheet } from './provider-add-sheet'
import { ProviderIcon } from './provider-icon'
import { SettingsIconTile } from './settings-icon-tile'
import { ProviderConnectionAdvancedPanels } from './settings-section-providers-connection-panels'
import { ProviderModelsCapabilitiesPanels } from './settings-section-providers-model-panels'
import {
  candidateExtensionKey,
  hasMatchingLocalProviders,
  LocalExtensionProviderDetailPanel,
  LocalExtensionSidebarGroup,
  useLocalProviderExtensions
} from './settings-section-providers-local-extensions'

export function ProvidersSettingsView({ view }: { view: Record<string, any> }): ReactElement {
  const { t, kun, update, showApiKey, selectControlClass, saveStatus, saveError, retrySave, zh, provider, sharedConnections, sharedConnectionsError, settingsConfigOpenError, openSettingsConfigFile, credentialRevealError, setSelectedProviderId, addMenuOpen, addProviderQuery, setAddProviderQuery, subscriptionRegion, setSubscriptionRegion, providerListQuery, setProviderListQuery, activeTab, setActiveTab, globalNetworkOpen, setGlobalNetworkOpen, expandedCapabilities, addProviderButtonRef, addProviderDialogRef, pendingImport, setPendingImport, displayProviders, activeRetry, isDraftActive, canEditActiveProviderId, activeKunProviderId, providerProxy, selectSharedModel, updateProviderProxy, setCapabilityExpanded, openAddProviderDialog, closeAddProviderDialog, handleAddProviderDialogKeyDown, handleSubscriptionRegionTabKeyDown, patchProviderProfile, updateModelProvider, updateActiveProviderCredential, toggleActiveProviderCredentialVisibility, flushSharedProviderCredential, updateModelProviderImage, removeModelProviderImage, updateModelProviderSpeech, removeModelProviderSpeech, updateModelProviderTextToSpeech, removeModelProviderTextToSpeech, updateModelProviderMusic, removeModelProviderMusic, updateModelProviderVideo, removeModelProviderVideo, updateModelProviderId, commitProviderDraft, cancelProviderDraft, addModelProvider, addDefaultModelProvider, removeModelProvider, deletingProviderId, runProbe, importPickedModels, activeProbe, probeBusy, probeNotice, activeBaseUrlInvalid, activeImageBaseUrlInvalid, activeSpeechBaseUrlInvalid, activeSpeechToggleDisabled, activeTextToSpeechBaseUrlInvalid, activeMusicBaseUrlInvalid, activeVideoBaseUrlInvalid, activeMissingCredential, providerSetupNeedsApiKey, activeProbeBlocked, activeCursorAccount, activeCursorAccountFresh, activeCursorApiKeyUrl, activeSharedConnection, activeCredentialNeedsReplacement, activeApiKeyPlaceholder, activeApiKeyValue, activeCredentialRevealBusy, activeTokenPlanRegions, filteredProviders, grouped, renderProviderButton, planAddEntries, apiAddEntries, showPlanAddGroup, renderAddEntry, pendingImportProvider,
    externalImportOpen, setExternalImportOpen, quickAddEntry, setQuickAddEntry, submitQuickAdd, stagedImportLink, setStagedImportLink, confirmStagedImport,
    importLinkInput, setImportLinkInput, importLinkError, setImportLinkError, stageImportLinkInput } = view
  const [fallbackLocalKey, setFallbackLocalKey] = useState<string | null>(null)
  const selectedLocalExtensionKey: string | null = view.selectedLocalExtensionKey !== undefined
    ? (view.selectedLocalExtensionKey as string | null)
    : fallbackLocalKey
  const setSelectedLocalExtensionKey: (key: string | null) => void =
    typeof view.setSelectedLocalExtensionKey === 'function'
      ? (view.setSelectedLocalExtensionKey as (key: string | null) => void)
      : setFallbackLocalKey
  const localExtensions = useLocalProviderExtensions({
    zh: Boolean(zh),
    selectedKey: selectedLocalExtensionKey,
    onSelectKey: setSelectedLocalExtensionKey
  })
  const activeProvider = view.activeProvider as ModelProviderProfileV1 | undefined
  const freeProviders = (view.freeProviders as ModelProviderProfileV1[] | undefined) ?? []
  const freeAddEntries = (view.freeAddEntries as any[] | undefined) ?? []
  const planProviders = view.planProviders as ModelProviderProfileV1[]
  const apiProviders = view.apiProviders as ModelProviderProfileV1[]
  const showDefaultProviderEntry = !displayProviders.some((item: ModelProviderProfileV1) =>
    item.id === DEFAULT_MODEL_PROVIDER_ID
  ) && (!addProviderQuery.trim() || 'deepseek'.includes(addProviderQuery.trim().toLowerCase()))
  const providerProxyPort = localModelProxyPort(providerProxy.url)
  const providerProxyInvalid = providerProxy.enabled === true && !isLocalModelProxyPort(providerProxyPort)
  return (
    <>
      {providerSetupNeedsApiKey ? (
        <div className="mb-6 flex items-start gap-3.5 rounded-2xl border border-amber-300/80 bg-amber-50/95 px-5 py-4 text-amber-950 shadow-sm dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-100">
          <SettingsIconTile icon={KeyRound} tone="amber" className="mt-0.5" />
          <div className="min-w-0">
            <div className="text-[15px] font-semibold">{t('apiKeyRequiredTitle')}</div>
            <p className="mt-1 text-[13px] leading-6 text-amber-900/90 dark:text-amber-100/90">
              {t('apiKeyRequiredBody')}
            </p>
          </div>
        </div>
      ) : null}
      <section className="ds-provider-workspace overflow-hidden rounded-xl border border-ds-border bg-ds-card">
        <header className="grid min-h-[76px] border-b border-ds-border-muted lg:grid-cols-[268px_minmax(0,1fr)]">
          <div
            className="grid min-w-0 content-start gap-3 border-b border-ds-border-muted px-4 py-3 lg:border-b-0 lg:border-r"
            data-testid="provider-workspace-meta"
          >
            <div className="flex min-w-0 items-center gap-3">
              <SettingsIconTile icon={Server} tone="blue" className="ds-provider-workspace-tile" />
              <div className="min-w-0">
                <h2 className="truncate text-[16px] font-semibold text-ds-ink">{t('settingsIaProviders')}</h2>
                <p className="mt-0.5 truncate text-[11.5px] text-ds-faint">
                  {zh
                    ? `${displayProviders.length + localExtensions.installed.length} 个已配置${localExtensions.pendingCandidates.length > 0 ? ` · ${localExtensions.pendingCandidates.length} 待安装` : ''}`
                    : `${displayProviders.length + localExtensions.installed.length} configured${localExtensions.pendingCandidates.length > 0 ? ` · ${localExtensions.pendingCandidates.length} new` : ''}`}
                </p>
              </div>
            </div>
            <div
              className="flex min-w-0 flex-wrap items-center gap-2"
              data-testid="provider-workspace-actions"
            >
              <button
                type="button"
                onClick={() => void openSettingsConfigFile()}
                title={t('modelProviderConfigFileHint')}
                className={settingsButtonClass({ size: 'compact', className: 'shrink-0 whitespace-nowrap' })}
              >
                <FilePenLine className="h-3.5 w-3.5" strokeWidth={2} />
                {t('modelProviderOpenConfigFile')}
              </button>
              <button
                ref={addProviderButtonRef}
                type="button"
                aria-haspopup="dialog"
                aria-expanded={addMenuOpen}
                onClick={openAddProviderDialog}
                className={settingsButtonClass({ size: 'compact', className: 'shrink-0 whitespace-nowrap' })}
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                {t('modelProviderAdd')}
              </button>
              <button
                type="button"
                data-testid="provider-add-local-via-chat"
                onClick={() => void localExtensions.openCreateInChat()}
                className={settingsButtonClass({ size: 'compact', className: 'shrink-0 whitespace-nowrap' })}
                title={t('modelProviderAddLocalChatDesc', {
                  defaultValue: zh
                    ? '跳回主会话并选择默认目录，注入提示词标签后用自然语言生成并管理本机扩展供应商。'
                    : 'Jump to a new chat in the default workspace with a prompt tag to build and manage a local provider extension in natural language.'
                })}
              >
                <Sparkles className="h-3.5 w-3.5 text-accent" strokeWidth={2} />
                {t('modelProviderAddLocalChatButton', { defaultValue: zh ? 'AI 接入本地' : 'Add local via AI' })}
              </button>
            </div>
          </div>
          <div className="grid min-w-0 content-start gap-2.5 px-4 py-3 sm:px-6">
            <p className="max-w-2xl px-1 text-[12px] leading-5 text-ds-muted">
              {t('providersDesc')}
              <span className="text-ds-faint"> {t('modelProviderConfigFileHint')}</span>
            </p>
          </div>
        </header>
        <div id="provider-workspace-panel-providers">
          <div className="grid min-w-0">
            <label className="grid gap-1.5 px-4 py-4 lg:hidden">
            <span className="flex items-center gap-2 text-[12px] font-semibold text-ds-muted">
              <ProviderIcon
                presetId={activeProvider?.presetSource?.presetId}
                providerId={activeProvider?.id}
                iconId={activeProvider?.iconId}
                className="h-4 w-4"
              />
              {t('modelProviderCompactSelect')}
            </span>
            <select
              className={providerSelectControlClass}
              value={localExtensions.selected ? selectedLocalExtensionKey ?? '' : activeProvider?.id ?? ''}
              onChange={(event) => {
                const nextValue = event.target.value
                if (nextValue.startsWith('ext:') || nextValue.startsWith('candidate:')) {
                  setSelectedLocalExtensionKey(nextValue)
                } else {
                  setSelectedLocalExtensionKey(null)
                  setSelectedProviderId(nextValue)
                }
              }}
            >
              {displayProviders.map((item: ModelProviderProfileV1) => (
                <option key={item.id} value={item.id}>{item.name.trim() || item.id}</option>
              ))}
              {localExtensions.installed.length > 0 || localExtensions.pendingCandidates.length > 0 ? (
                <optgroup label={t('modelProviderGroupLocalExtensions', { defaultValue: zh ? '本地扩展' : 'Local extensions' })}>
                  {localExtensions.installed.map((item) => (
                    <option key={item.key} value={item.key}>{item.displayName}</option>
                  ))}
                  {localExtensions.pendingCandidates.map((candidate) => (
                    <option key={candidateExtensionKey(candidate.path)} value={candidateExtensionKey(candidate.path)}>
                      {candidate.displayName} ({zh ? '待安装' : 'New'})
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
          </label>
          <div className="grid min-w-0 lg:grid-cols-[268px_minmax(0,1fr)]">
            <aside className="hidden min-w-0 content-start gap-4 border-r border-ds-border-muted bg-ds-sidebar/45 p-4 lg:grid">
              <label className="relative block">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ds-faint"
                  strokeWidth={1.9}
                />
                <input
                  value={providerListQuery}
                  onChange={(event) => setProviderListQuery(event.target.value)}
                  placeholder={t('modelProviderSearchPlaceholder')}
                  aria-label={t('modelProviderSearchPlaceholder')}
                  className="h-10 w-full rounded-lg border border-ds-border bg-ds-card pl-9 pr-3 text-[12.5px] text-ds-ink transition placeholder:text-ds-faint focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/15"
                />
              </label>
              {grouped ? (
                <>
                  {freeProviders.length > 0 ? (
                    <ProviderListGroup label={t('modelProviderGroupFree')} count={freeProviders.length}>
                      {freeProviders.map(renderProviderButton)}
                    </ProviderListGroup>
                  ) : null}
                  {planProviders.length > 0 ? (
                    <ProviderListGroup label={t('modelProviderGroupPlans')} count={planProviders.length}>
                      {planProviders.map(renderProviderButton)}
                    </ProviderListGroup>
                  ) : null}
                  {apiProviders.length > 0 ? (
                    <ProviderListGroup label={t('modelProviderGroupApi')} count={apiProviders.length}>
                      {apiProviders.map(renderProviderButton)}
                    </ProviderListGroup>
                  ) : null}
                </>
              ) : (
                <div className="grid gap-2">{apiProviders.map(renderProviderButton)}</div>
              )}
              <LocalExtensionSidebarGroup
                state={localExtensions}
                query={providerListQuery}
                selectedKey={selectedLocalExtensionKey}
                onSelectKey={(key) => setSelectedLocalExtensionKey(key)}
                t={t}
              />
              {filteredProviders.length === 0 && displayProviders.length > 0 && !hasMatchingLocalProviders(localExtensions, providerListQuery) ? (
                <p className="rounded-xl border border-dashed border-ds-border-muted px-3 py-6 text-center text-[12px] text-ds-faint">
                  {t('modelProviderSearchEmpty', { query: providerListQuery.trim() })}
                </p>
              ) : null}
            </aside>
            {localExtensions.selected ? (
              <LocalExtensionProviderDetailPanel
                state={localExtensions}
                selection={localExtensions.selected}
              />
            ) : activeProvider ? (
              <div className="grid min-w-0 content-start gap-5 px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-ds-border-muted pb-5">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-ds-border-muted bg-ds-main/45 text-ds-muted">
                      <ProviderIcon
                        presetId={activeProvider.presetSource?.presetId}
                        providerId={activeProvider.id}
                        iconId={activeProvider.iconId}
                        className="h-6 w-6"
                      />
                    </span>
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-ds-faint">
                        <span>{t('providers')}</span>
                        <span aria-hidden="true">/</span>
                        <span className="truncate">{activeProvider.id}</span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2.5">
                        <h2 className="min-w-0 truncate text-[28px] font-semibold leading-none tracking-[-0.025em] text-ds-ink">
                          {activeProvider.name.trim() || activeProvider.id}
                        </h2>
                        {isDraftActive ? (
                          <StatusPill tone="warning">{t('modelProviderDraftBadge')}</StatusPill>
                        ) : (
                          <StatusPill
                            tone={activeProbeBlocked ? 'warning' : 'success'}
                            icon={activeProbeBlocked
                              ? <AlertCircle className="h-3 w-3" />
                              : <CheckCircle2 className="h-3 w-3" strokeWidth={2} />}
                          >
                            {activeProbeBlocked ? t('modelProviderNeedsConfiguration') : t('modelProviderReady')}
                          </StatusPill>
                        )}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12.5px] text-ds-muted">
                        <span>{t(MODEL_ENDPOINT_FORMAT_LABEL_KEYS[activeProvider.endpointFormat])}</span>
                        <span aria-hidden="true">·</span>
                        <span>{t('modelProviderModelCount', { total: providerModelCount(activeProvider) })}</span>
                        {activeKunProviderId === activeProvider.id ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{t('modelProviderInUse')}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                    {!isDraftActive ? (
                      <StatusPill
                        tone={saveStatus === 'error' ? 'error' : saveStatus === 'saved' ? 'success' : 'muted'}
                        icon={saveStatus === 'saved' ? <Check className="h-3 w-3" strokeWidth={2.2} /> : undefined}
                        title={saveStatus === 'error' ? saveError : undefined}
                      >
                        {saveStatus === 'saving'
                          ? t('applying')
                          : saveStatus === 'error'
                            ? t('applyFailed')
                            : saveStatus === 'saved'
                              ? t('applied')
                              : t('autoApplyHint')}
                      </StatusPill>
                    ) : null}
                    <button aria-busy={Boolean(probeBusy && activeProbe?.mode === 'fetch')} className={settingsButtonClass()}
                      type="button"
                      data-testid="provider-fetch-models"
                      disabled={probeBusy || activeProbeBlocked}
                      title={activeMissingCredential
                        ? t('modelProviderPresetMissingKeyForProbe')
                        : activeBaseUrlInvalid
                          ? t('modelProviderInvalidUrl')
                          : t('modelProviderFetchModels')}
                      onClick={() => void runProbe(activeProvider, 'fetch')}
                    >
                      {probeBusy && activeProbe?.mode === 'fetch'
                        ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.9} />
                        : <Download className="h-3.5 w-3.5" strokeWidth={1.9} />}
                      {t('modelProviderFetchModels')}
                    </button>
                    <button aria-busy={Boolean(probeBusy && activeProbe?.mode === 'test')} className={settingsButtonClass()}
                      type="button"
                      disabled={probeBusy || activeProbeBlocked}
                      title={activeMissingCredential
                        ? t('modelProviderPresetMissingKeyForProbe')
                        : activeBaseUrlInvalid
                          ? t('modelProviderInvalidUrl')
                          : undefined}
                      onClick={() => void runProbe(activeProvider, 'test')}
                    >
                      {probeBusy && activeProbe?.mode === 'test'
                        ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.9} />
                        : <PlugZap className="h-3.5 w-3.5" strokeWidth={1.9} />}
                      {t('modelProviderTestConnection')}
                    </button>
                    {!isDraftActive ? (
                      <button
                        type="button"
                        data-testid="provider-delete"
                        disabled={Boolean(deletingProviderId)}
                        aria-busy={deletingProviderId === activeProvider.id}
                        onClick={() => void removeModelProvider(activeProvider.id)}
                        className={settingsButtonClass({ variant: 'danger' })}
                      >
                        {deletingProviderId === activeProvider.id
                          ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.9} />
                          : <Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} />}
                        {deletingProviderId === activeProvider.id
                          ? t('modelProviderDeleting', { defaultValue: 'Deleting...' })
                          : t('modelProviderRemove')}
                      </button>
                    ) : null}
                  </div>
                </div>
                <SettingsSubTabs<ProviderTaskTab>
                  baseId="provider-settings"
                  ariaLabel={t('modelProviderWorkspaceTabs')}
                  items={PROVIDER_TASK_TABS.map((tab) => ({
                    id: tab.id,
                    label: t(tab.labelKey)
                  }))}
                  value={activeTab}
                  onChange={setActiveTab}
                />
                {settingsConfigOpenError ? <InlineNoticeView notice={{ tone: 'error', message: settingsConfigOpenError }} /> : null}
                {sharedConnectionsError ? (
                  <InlineNoticeView notice={{ tone: 'error', message: sharedConnectionsError }} />
                ) : null}
                {probeNotice ? <InlineNoticeView notice={probeNotice} /> : null}
                <ProviderConnectionAdvancedPanels view={view} />
                <ProviderModelsCapabilitiesPanels view={view} />
                {activeProvider ? (
                  <ProviderReliabilityPanel
                    provider={activeProvider}
                    providerSettings={provider}
                    t={t}
                    activeTab={activeTab}
                    onFailoverChange={(failover) => update({ provider: { failover } })}
                  />
                ) : null}
                {isDraftActive ? (
                  <div className="sticky bottom-0 z-10 -mx-1 mt-2 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-accent/30 bg-ds-card/95 px-4 py-3 shadow-lg backdrop-blur">
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-semibold text-ds-ink">{t('modelProviderDraftSection')}</div>
                      <p className="mt-0.5 text-[12px] text-ds-faint">
                        {activeProvider.apiKey.trim()
                          ? t('modelProviderDraftHintReady')
                          : t('modelProviderDraftHintNoKey')}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <button className={settingsButtonClass()}
                        type="button"
                        onClick={cancelProviderDraft}
                      >
                        {t('modelProviderDraftDiscard')}
                      </button>
                      <button
                        type="button"
                        onClick={commitProviderDraft}
                        className={settingsButtonClass({ variant: 'primary' })}
                      >
                        <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                        {t('modelProviderDraftConfirm')}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="grid min-w-0 content-center justify-items-center gap-3 px-6 py-12 text-center">
                <p className="text-[13px] text-ds-muted">
                  {t('modelProviderEmpty', { defaultValue: 'Add a provider to configure models and start chatting.' })}
                </p>
                <button
                  type="button"
                  onClick={openAddProviderDialog}
                  className={settingsButtonClass({ variant: 'primary' })}
                >
                  <Plus className="h-4 w-4" strokeWidth={2} />
                  {t('modelProviderAdd')}
                </button>
              </div>
            )}
          </div>
          </div>
        </div>
      </section>
      <ProviderConfigurationPanel t={t} activeProviderId={activeProvider?.id} openProviderReference={view.openProviderReference} />
      <details
        className="group rounded-2xl border border-ds-border bg-ds-card/95 shadow-sm"
        open={globalNetworkOpen === true}
        onToggle={(event) => setGlobalNetworkOpen(event.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 [&::-webkit-details-marker]:hidden">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[14px] font-semibold text-ds-ink">{t('modelProviderGlobalNetwork')}</h2>
              <StatusPill tone={providerProxy.enabled ? 'success' : 'muted'}>
                {providerProxy.enabled ? t('proxyEnabled') : t('modelProviderCapabilityDisabled')}
              </StatusPill>
            </div>
            <p className="mt-1 text-[12.5px] leading-5 text-ds-muted">{t('proxyUrlDesc')}</p>
          </div>
          <ChevronDown className="h-4 w-4 shrink-0 text-ds-faint transition group-open:rotate-180" strokeWidth={1.9} />
        </summary>
        <div className="grid gap-3 border-t border-ds-border-muted px-5 py-4 md:grid-cols-[220px_minmax(0,1fr)]">
            <label className="flex items-center justify-between gap-3 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[13px] text-ds-muted shadow-sm">
              <span>{t('proxyEnabled')}</span>
              <Toggle
                ariaLabel={t('proxyEnabled')}
                checked={providerProxy.enabled === true}
                onChange={(enabled) => updateProviderProxy({ enabled })}
              />
            </label>
            <input
              className={`${textInputClass} ${providerProxyInvalid ? 'border-red-400/70 focus:border-red-500/70 focus:ring-red-500/15' : ''}`}
              placeholder={t('proxyUrlPlaceholder')}
              value={providerProxyPort}
              inputMode="numeric"
              pattern="[0-9]*"
              spellCheck={false}
              aria-label={t('proxyUrl')}
              aria-invalid={providerProxyInvalid}
              aria-describedby={providerProxyInvalid ? 'provider-proxy-url-error' : undefined}
              onChange={(e) => updateProviderProxy({ url: localModelProxyUrl(e.target.value) })}
            />
            {providerProxyInvalid ? (
              <div className="md:col-start-2" id="provider-proxy-url-error">
                <InlineNoticeView notice={{ tone: 'error', message: t('proxyUrlInvalid') }} />
              </div>
            ) : null}
        </div>
      </details>
      {addMenuOpen ? (
        <ProviderAddSheet
          t={t}
          dialogRef={addProviderDialogRef}
          onKeyDown={handleAddProviderDialogKeyDown}
          onClose={closeAddProviderDialog}
          query={addProviderQuery}
          setQuery={setAddProviderQuery}
          onOpenExternalImport={() => setExternalImportOpen(true)}
          importLinkInput={importLinkInput}
          setImportLinkInput={setImportLinkInput}
          importLinkError={importLinkError}
          clearImportLinkError={() => setImportLinkError('')}
          onStageImportLink={stageImportLinkInput}
          onAddCustom={addModelProvider}
          onAddLocalViaChat={() => void localExtensions.openCreateInChat()}
          onLoadLocalExtensionDir={localExtensions.supported ? () => void localExtensions.pickAndInstallDirectory() : undefined}
          onAddDefault={addDefaultModelProvider}
          showDefaultProviderEntry={showDefaultProviderEntry}
          freeAddEntries={freeAddEntries}
          planAddEntries={planAddEntries}
          apiAddEntries={apiAddEntries}
          showPlanAddGroup={showPlanAddGroup}
          renderAddEntry={renderAddEntry}
          subscriptionRegion={subscriptionRegion}
          setSubscriptionRegion={setSubscriptionRegion}
          onRegionTabKeyDown={handleSubscriptionRegionTabKeyDown}
        />
      ) : null}
      {pendingImport && pendingImportProvider ? (
      <ProviderModelImportDialog
        provider={pendingImportProvider}
        providerModelIds={pendingImport.providerModelIds}
        catalogResult={pendingImport.catalogResult}
        catalogLoading={pendingImport.catalogLoading}
        providerError={pendingImport.providerError}
        authoritative={pendingImport.authoritative}
        discoverySource={pendingImport.discoverySource}
        t={t}
        onCancel={() => setPendingImport(null)}
        onConfirm={async (picked) => {
          await importPickedModels(
            pendingImportProvider,
            picked,
            pendingImport.authoritative,
            pendingImport.modelAliases,
            pendingImport.discoveredModelProfiles
          )
          setPendingImport(null)
        }}
      />
    ) : null}
    {quickAddEntry ? (
      <ProviderQuickAddPanel
        preset={quickAddEntry.preset}
        mode={quickAddEntry.mode}
        providers={displayProviders}
        t={t}
        onClose={() => setQuickAddEntry(null)}
        onSubmit={submitQuickAdd}
      />
    ) : null}
    {externalImportOpen ? (
      <ProviderExternalImportDialog
        t={t}
        onClose={() => setExternalImportOpen(false)}
        onImported={(providerIds) => {
          const last = providerIds[providerIds.length - 1]
          if (last) setSelectedProviderId(last)
        }}
      />
    ) : null}
    {stagedImportLink ? (
      <ProviderImportLinkConfirmDialog
        staged={stagedImportLink}
        t={t}
        onCancel={() => setStagedImportLink(null)}
        onConfirm={(providerId, unchanged) => {
          void confirmStagedImport(providerId, unchanged === true)
        }}
      />
    ) : null}
    </>
  )
}
