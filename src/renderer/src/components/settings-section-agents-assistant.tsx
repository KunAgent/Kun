import { LearningObserverSettings } from '../term-learning/ObserverSettings'
import { useLearningSession } from '../term-learning/learning-preference'
import { changeLearningSetting } from '../term-learning/learning-actions'
import { settingsButtonClass } from './settings-button'
import type {
  ModelProviderProfileV1
} from '@shared/app-settings'
import {
  DEFAULT_KUN_DATA_DIR,
  DEFAULT_MODEL_PROVIDER_ID,
  DEFAULT_PROMPT_OPTIMIZATION_PROMPT,
  MIN_KUN_LOCAL_PORT
} from '@shared/app-settings'
import { persistComposerModel } from '../store/chat-store-helpers'
import { isKunRuntimeInsecure } from '@shared/app-settings-kun-migration'
import { type ReactElement } from 'react'
import { formatCompactNumber } from '../hooks/use-thread-usage'
import { ComposerPredictionSettings } from './settings-section-assistant-composer-prediction'
import { FastContextSettingsPanel } from './settings-section-assistant-fast-context'
import { ComposerPersonaSettingsPanel } from './settings-section-assistant-persona'
import { BrowserUseSettingsPanel } from './settings-section-agent-panels'
import {
  ModelSelect,
  SecretInput,
  SettingRow,
  SettingsCard,
  SettingsReveal,
  Toggle
} from './settings-controls'

const EMERGENCY_RESET_MODEL = 'deepseek-flash'

export function AgentsAssistantSettingsPanel({ view }: { view: Record<string, any> }): ReactElement {
  const {
    t, openSettingsCategory, form, kun, update, updateKun, selectControlClass, agentsSectionRef, runtimeInfo,
    modelProviders, activeProvider, activeProviderModels, promptOptimization, promptOptimizationModels,
    promptOptimizationDefaultModel, updatePromptOptimization, selectKunProvider, fastContext, updateFastContext,
    browserUse, updateBrowserUse
  } = view
  const learning = useLearningSession()
  return (
    <div id="agents-settings-panel-assistant" ref={agentsSectionRef} className="ds-settings-panel-stack">
      <SettingsCard title={t('settingsIaModelCard')} description={t('settingsIaModelCardDesc')}>
        <SettingRow
          title={t('kunProvider')}
          description={t('kunProviderSelectDesc')}
          control={
            <select
              className={selectControlClass}
              value={activeProvider?.id ?? DEFAULT_MODEL_PROVIDER_ID}
              onChange={(e) => selectKunProvider(e.target.value)}
            >
              {modelProviders.map((item: ModelProviderProfileV1) => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </select>
          }
        />
        <SettingRow
          title={t('kunModel')}
          description={t('kunModelDesc')}
          control={
            <ModelSelect
              value={kun.model}
              options={activeProviderModels}
              optionLabel={(model) =>
                model === activeProviderModels[0]
                  ? t('modelSelectDefaultSuffix', { model })
                  : model}
              allowCustom
              customLabel={t('modelSelectCustomOption')}
              customPlaceholder={t('modelSelectCustomPlaceholder')}
              selectClassName={selectControlClass}
              onChange={(model) => {
                const next = model.trim()
                updateKun({ model: next || (activeProviderModels[0] ?? kun.model) })
              }}
            />
          }
        />
        <SettingRow
          title={t('kunResetDefaultModel')}
          description={t('kunResetDefaultModelDesc', { model: EMERGENCY_RESET_MODEL })}
          control={
            <button className={settingsButtonClass()}
              type="button"
              onClick={() => {
                updateKun({ model: EMERGENCY_RESET_MODEL })
                persistComposerModel(EMERGENCY_RESET_MODEL)
              }}
            >
              {t('kunResetDefaultModelAction', { model: EMERGENCY_RESET_MODEL })}
            </button>
          }
        />
      </SettingsCard>
      <SettingsCard title={t('settingsIaPromptCard')}>
        <SettingRow
          title={t('codePromptPrefix')}
          description={t('codePromptPrefixDesc')}
          wideControl
          control={
            <textarea
              value={form?.codePromptPrefix ?? ''}
              onChange={(e) => update({ codePromptPrefix: e.target.value })}
              placeholder={t('codePromptPrefixPlaceholder')}
              className="min-h-[110px] w-full resize-y rounded-xl border border-ds-border bg-ds-main/60 px-3 py-3 text-[14px] leading-6 text-ds-ink outline-none focus:border-accent/40 focus:ring-1 focus:ring-accent/25"
            />
          }
        />
        <SettingRow
          title={t('kunPromptOptimization')}
          description={t('kunPromptOptimizationDesc')}
          control={
            <Toggle
              checked={promptOptimization.enabled}
              onChange={(enabled) => updatePromptOptimization({ enabled })}
            />
          }
        />
        <SettingsReveal open={promptOptimization.enabled === true}>
          <SettingRow
            title={t('kunPromptOptimizationConfig')}
            description={t('kunPromptOptimizationConfigDesc')}
            wideControl
            control={
              <div className="grid gap-3 lg:grid-cols-[minmax(0,220px)_minmax(0,1fr)_minmax(120px,160px)]">
                <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                  {t('kunPromptOptimizationProvider')}
                  <select
                    className={selectControlClass}
                    value={promptOptimization.providerId?.trim() || ''}
                    onChange={(e) => {
                      const providerId = e.target.value
                      const nextProvider = modelProviders.find((item: ModelProviderProfileV1) => item.id === providerId) ?? activeProvider
                      const keepModel = nextProvider?.models.includes(promptOptimization.model) === true
                      // Choosing "Follow composer" unpins both fields.
                      updatePromptOptimization({
                        providerId,
                        model: providerId && keepModel ? promptOptimization.model : ''
                      })
                    }}
                  >
                    <option value="">{t('kunPromptOptimizationFollowComposer')}</option>
                    {modelProviders.map((item: ModelProviderProfileV1) => (
                      <option key={item.id} value={item.id}>{item.name}</option>
                    ))}
                  </select>
                </label>
                <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                  {t('kunPromptOptimizationModel')}
                  <ModelSelect
                    value={promptOptimization.model}
                    options={promptOptimizationModels}
                    defaultLabel={promptOptimization.providerId?.trim()
                      ? t('kunPromptOptimizationModelDefault', { model: promptOptimizationDefaultModel })
                      : t('kunPromptOptimizationFollowComposer')}
                    optionLabel={(model) => model}
                    allowCustom
                    customLabel={t('modelSelectCustomOption')}
                    customPlaceholder={t('modelSelectCustomPlaceholder')}
                    selectClassName={selectControlClass}
                    onChange={(model) => updatePromptOptimization({ model: model.trim() })}
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                  {t('kunPromptOptimizationTimeoutSeconds')}
                  <input
                    type="number"
                    min={5}
                    max={115}
                    step={5}
                    className="rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[14px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                    value={Math.round(promptOptimization.timeoutMs / 1000)}
                    onChange={(e) => {
                      const seconds = Number(e.target.value)
                      if (Number.isFinite(seconds) && seconds > 0) updatePromptOptimization({ timeoutMs: Math.round(seconds * 1000) })
                    }}
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted lg:col-span-3">
                  {t('kunPromptOptimizationPrompt')}
                  <textarea
                    value={promptOptimization.prompt}
                    onChange={(e) => updatePromptOptimization({ prompt: e.target.value })}
                    placeholder={DEFAULT_PROMPT_OPTIMIZATION_PROMPT}
                    className="min-h-[140px] w-full resize-y rounded-xl border border-ds-border bg-ds-main/60 px-3 py-3 text-[13px] leading-6 text-ds-ink outline-none focus:border-accent/40 focus:ring-1 focus:ring-accent/25"
                  />
                </label>
              </div>
            }
          />
        </SettingsReveal>
        <SettingRow
          id="settings-term-learning"
          title={t('kunTermLearning')}
          description={t('kunTermLearningDesc')}
          control={<Toggle ariaLabel={t('kunTermLearning')} checked={Boolean(learning)} onChange={changeLearningSetting} />}
        />
        {learning && <LearningObserverSettings session={learning} providers={modelProviders} value={kun.learningObserver}
          selectClass={selectControlClass} onChange={learningObserver => updateKun({ learningObserver })} />}
        <ComposerPredictionSettings
          t={t}
          value={kun.composerPrediction ?? { enabled: false, providerId: '', model: '' }}
          modelProviders={modelProviders}
          selectControlClass={selectControlClass}
          onChange={(composerPrediction) => updateKun({ composerPrediction })}
        />
      </SettingsCard>
      <ComposerPersonaSettingsPanel
        t={t}
        enabled={form.codeAgentPersonaEnabled !== false}
        presets={form.codeAgentPresets ?? []}
        onEnabledChange={(enabled) => update({ codeAgentPersonaEnabled: enabled })}
        onPresetsChange={(next) => update({ codeAgentPresets: next })}
      />
      <FastContextSettingsPanel
        t={t}
        value={fastContext}
        modelProviders={modelProviders}
        leadProviderId={kun.providerId}
        leadModel={kun.model}
        selectControlClass={selectControlClass}
        onChange={updateFastContext}
      />
      <div className="ds-settings-feature-list">
        <BrowserUseSettingsPanel
          t={t}
          value={browserUse}
          capability={runtimeInfo?.capabilities?.browserUse}
          selectControlClass={selectControlClass}
          onChange={updateBrowserUse}
        />
      </div>
      <SettingsCard>
        <SettingRow
          title={t('autoStart')}
          description={t('autoStartDesc')}
          control={
            <Toggle
              checked={kun.autoStart}
              onChange={(v) => updateKun({ autoStart: v })}
            />
          }
        />
        <SettingRow
          title={t('settingsIaRuntimeLinkTitle')}
          description={t('settingsIaRuntimeLinkDesc')}
          control={
            <button type="button" className={settingsButtonClass()} onClick={() => openSettingsCategory?.('agentRuntime')}>
              {t('settingsIaRuntimeLinkAction')}
            </button>
          }
        />
      </SettingsCard>
    </div>
  )
}

/** The local service behind the assistant: lives on the Advanced runtime page. */
export function AgentsServiceSettingsCard({ view }: { view: Record<string, any> }): ReactElement {
  const {
    t, openStorageSettings, kun, updateKun, showRuntimeToken, setShowRuntimeToken, portError,
    compactHomePath, expandHomePath, runtimeInfo, toolDiagnostics, productionManagedDataDir,
    windowsStorageManagement, tokenEconomy, tokenEconomySavingsState, tokenEconomySavings,
    updateTokenEconomy, instructions, updateInstructions
  } = view
  return (
    <SettingsCard title={t('settingsIaServiceCard')} description={t('kunAssistantAdvancedDesc')}>
      <SettingRow
        title={t('port')}
        description={t('portDesc')}
        control={
          <div>
            <input
              type="number"
              min={MIN_KUN_LOCAL_PORT}
              max={65535}
              className={`w-28 rounded-xl border bg-ds-card px-3 py-2 text-[14px] text-ds-ink shadow-sm focus:outline-none focus:ring-1 ${
                portError
                  ? 'border-red-400 focus:ring-red-300'
                  : 'border-ds-border focus:border-accent/40 focus:ring-accent/30'
              }`}
              value={kun.port}
              onChange={(e) => updateKun({ port: Number(e.target.value) })}
            />
            {portError ? (
              <p className="mt-1 text-[12px] text-red-700 dark:text-red-300">{portError}</p>
            ) : null}
          </div>
        }
      />
      <SettingRow
        title={t('kunBinary')}
        description={t('kunBinaryDesc')}
        control={
          <input
            className="w-full min-w-0 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[14px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30 md:max-w-md"
            placeholder={t('kunBinaryPlaceholder')}
            value={compactHomePath(kun.binaryPath)}
            onChange={(e) => updateKun({ binaryPath: expandHomePath(e.target.value) })}
          />
        }
      />
      <SettingRow
        title={t('kunDataDir')}
        description={t('kunDataDirDesc')}
        control={
          <div className="flex w-full min-w-0 gap-2 md:max-w-md">
            <input
              readOnly={productionManagedDataDir}
              className="min-w-0 flex-1 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[14px] text-ds-ink shadow-sm read-only:cursor-default read-only:text-ds-muted focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
              placeholder={DEFAULT_KUN_DATA_DIR}
              value={compactHomePath(kun.dataDir)}
              onChange={(e) => {
                if (!productionManagedDataDir) {
                  updateKun({ dataDir: expandHomePath(e.target.value) })
                }
              }}
            />
            {windowsStorageManagement ? (
              <button type="button" className={settingsButtonClass({ className: 'shrink-0' })} onClick={openStorageSettings}>{t('storageRelocation')}</button>
            ) : null}
          </div>
        }
      />
      <SettingRow
        title={t('runtimeToken')}
        description={t('runtimeTokenDesc')}
        control={
          <SecretInput
            value={kun.runtimeToken}
            onChange={(value) => updateKun({ runtimeToken: value })}
            visible={showRuntimeToken}
            onToggleVisibility={() => setShowRuntimeToken((value: boolean) => !value)}
            showLabel={t('showSecret')}
            hideLabel={t('hideSecret')}
            className="md:max-w-md"
          />
        }
      />
      <SettingRow
        title={t('kunInsecure')}
        description={t('kunInsecureDesc')}
        control={
          <Toggle
            checked={isKunRuntimeInsecure(kun)}
            onChange={(v) => updateKun({ insecure: v })}
          />
        }
      />
      <SettingRow
        title={t('kunTokenEconomy')}
        description={t('kunTokenEconomyDesc')}
        control={
          <div className="flex min-w-0 flex-col items-start gap-2 sm:items-end">
            <Toggle
              checked={tokenEconomy.enabled}
              onChange={(enabled) => updateTokenEconomy({ enabled })}
            />
            {tokenEconomy.enabled ? (
              <div className="max-w-full rounded-lg border border-emerald-400/25 bg-emerald-500/10 px-2.5 py-1.5 text-[12px] font-medium leading-5 text-emerald-700 dark:text-emerald-200">
                {tokenEconomySavings ? (
                  <span>
                    {t('kunTokenEconomySavings', {
                      tokens: formatCompactNumber(tokenEconomySavings.tokens)
                    })}
                  </span>
                ) : tokenEconomySavingsState.loading ? (
                  <span>{t('kunTokenEconomySavingsLoading')}</span>
                ) : (
                  <span>{t('kunTokenEconomySavingsEmpty')}</span>
                )}
              </div>
            ) : null}
          </div>
        }
      />
      <SettingRow
        title={t('kunInstructions')}
        description={t('kunInstructionsDesc')}
        control={
          <div className="flex min-w-0 flex-col items-start gap-2 sm:items-end">
            <Toggle
              checked={instructions.enabled}
              onChange={(enabled) => updateInstructions({ enabled })}
            />
            <div className="max-w-full rounded-lg border border-ds-border-muted bg-ds-main/40 px-2.5 py-1.5 text-[12px] leading-5 text-ds-muted">
              {t('kunInstructionsDiagnostics', {
                count: toolDiagnostics?.instructions?.lastInjection?.sources?.length ?? runtimeInfo?.capabilities?.instructions?.lastSourceCount ?? 0
              })}
            </div>
          </div>
        }
      />
    </SettingsCard>
  )
}
