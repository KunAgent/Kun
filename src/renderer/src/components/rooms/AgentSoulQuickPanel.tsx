import { useEffect, useState, type ReactElement } from 'react'
import { Check } from 'lucide-react'
import { KubaiFileText as FileText, KubaiSparkles as Sparkles } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import type { AgentIdentity } from '@shared/rooms-api'
import { agentPath, useAgentResource } from './agent-client'
import { roomRequestId, roomsRequest } from './rooms-client'

const STYLE_CHIP_KEYS = [
  'agentsSoulChip_conclusionFirst',
  'agentsSoulChip_conciseDirect',
  'agentsSoulChip_alignBeforeCode',
  'agentsSoulChip_proactiveRisks'
] as const

const CODE_POLICY_LABELS = {
  confirm: 'roomsWorkbenchPolicy_confirm',
  auto: 'roomsWorkbenchPolicy_auto',
  off: 'roomsWorkbenchPolicy_off'
} as const

function toggleInstructionLine(text: string, phrase: string): string {
  const lines = text.split('\n').map((line) => line.trimEnd())
  const normalized = phrase.trim()
  const idx = lines.findIndex((line) => line.replace(/^[-*]\s*/, '').trim() === normalized)
  if (idx >= 0) {
    return lines.filter((_, i) => i !== idx).join('\n').trim()
  }
  const nextLine = `- ${normalized}`
  return text.trim() ? `${text.trimEnd()}\n${nextLine}` : nextLine
}

function hasInstructionLine(text: string, phrase: string): boolean {
  const normalized = phrase.trim()
  return text.split('\n').some((line) => line.replace(/^[-*]\s*/, '').trim() === normalized)
}

export function AgentSoulQuickPanel({
  agentId,
  agent: initialAgent,
  active,
  onAgentUpdated,
  onOpenMarkdown
}: {
  agentId: string
  agent?: AgentIdentity | null
  active: boolean
  onAgentUpdated?: (agent?: AgentIdentity) => void
  onOpenMarkdown?: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const loaded = useAgentResource<{ agent: AgentIdentity }>(
    initialAgent ? null : agentPath(agentId),
    active && !initialAgent
  )
  const agent = initialAgent ?? loaded.data?.agent ?? null
  const [instructions, setInstructions] = useState(agent?.instructions ?? '')
  const [codePolicy, setCodePolicy] = useState<'off' | 'confirm' | 'auto'>(agent?.workbench?.code ?? 'confirm')
  const [readMemory, setReadMemory] = useState(agent?.memory.readEnabled !== false)
  const [captureMemory, setCaptureMemory] = useState(agent?.memory.captureEnabled !== false)
  const [busy, setBusy] = useState(false)
  const [savedNotice, setSavedNotice] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!agent) return
    setInstructions(agent.instructions ?? '')
    setCodePolicy(agent.workbench?.code ?? 'confirm')
    setReadMemory(agent.memory.readEnabled !== false)
    setCaptureMemory(agent.memory.captureEnabled !== false)
    setSavedNotice('')
    setError('')
  }, [agent?.id, agent?.revision, agent?.instructions, agent?.workbench?.code, agent?.memory.readEnabled, agent?.memory.captureEnabled])

  if (!agent) {
    return (
      <div className="agent-soul-panel">
        {loaded.error ? <p role="alert" className="rooms-run-error">{loaded.error}</p>
          : <p role="status" className="rooms-run-note">{t('roomsLoading')}</p>}
      </div>
    )
  }

  const save = async () => {
    if (busy) return
    setBusy(true)
    setSavedNotice('')
    setError('')
    try {
      const nextWorkbench = {
        code: codePolicy,
        work: agent.workbench?.work ?? (agent.executor ? 'off' : 'read'),
        maxActiveTasks: agent.workbench?.maxActiveTasks ?? 3,
        ...(!agent.executor && codePolicy !== 'off' && agent.workbench?.defaultCodeRoute
          ? { defaultCodeRoute: agent.workbench.defaultCodeRoute }
          : {})
      }
      const res = await roomsRequest<{ agent: AgentIdentity }>(agentPath(agent.id), 'PATCH', {
        clientRequestId: roomRequestId(),
        expectedRevision: agent.revision,
        instructions,
        workbench: nextWorkbench,
        memory: { readEnabled: readMemory, captureEnabled: captureMemory }
      })
      onAgentUpdated?.(res.agent)
      if (!initialAgent) loaded.refresh()
      setSavedNotice(t('agentsSoulSaved'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="agent-soul-panel" aria-label={t('agentsSoulTitle')}>
      <div className="agent-soul-section">
        <div className="agent-soul-head">
          <h4><Sparkles size={13} aria-hidden="true" />{t('agentsSoulChipsTitle')}</h4>
          {onOpenMarkdown ? (
            <button type="button" className="rooms-run-secondary inline-flex items-center gap-1 text-xs" onClick={onOpenMarkdown}>
              <FileText size={12} aria-hidden="true" />
              <span>SOUL.md</span>
            </button>
          ) : null}
        </div>
        <div className="agent-soul-chips">
          {STYLE_CHIP_KEYS.map((key) => {
            const label = t(key)
            const selected = hasInstructionLine(instructions, label)
            return (
              <button
                key={key}
                type="button"
                className={`agent-soul-chip${selected ? ' is-selected' : ''}`}
                aria-pressed={selected}
                onClick={() => {
                  setInstructions((current) => toggleInstructionLine(current, label))
                  setSavedNotice('')
                }}
              >
                {selected ? <Check size={11} aria-hidden="true" /> : null}
                <span>{label}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="agent-soul-section">
        <h4>{t('roomsWorkbenchPolicyCode')}</h4>
        <div className="agent-soul-policy-row" role="group" aria-label={t('roomsWorkbenchPolicyCode')}>
          {(['confirm', 'auto', 'off'] as const).map((level) => (
            <button
              key={level}
              type="button"
              className={`agent-soul-policy-pill${codePolicy === level ? ' is-selected' : ''}`}
              aria-pressed={codePolicy === level}
              onClick={() => { setCodePolicy(level); setSavedNotice('') }}
            >
              {t(CODE_POLICY_LABELS[level])}
            </button>
          ))}
        </div>
        {!agent.executor && codePolicy !== 'off' ? (
          <p className="rooms-run-note">
            {t('roomsWorkbenchDefaultCodeRoute')}:{' '}
            <strong>
              {agent.workbench?.defaultCodeRoute
                ? `${agent.workbench.defaultCodeRoute.harnessId} · ${agent.workbench.defaultCodeRoute.model}`
                : t('roomsWorkbenchDefaultCodeRouteShortAuto')}
            </strong>
          </p>
        ) : null}
      </div>

      <div className="agent-soul-section agent-soul-toggles">
        <label className="agent-checkbox">
          <input type="checkbox" checked={readMemory} onChange={(e) => { setReadMemory(e.target.checked); setSavedNotice('') }} />
          <span>{t('agentsReadMemory')}</span>
        </label>
        <label className="agent-checkbox">
          <input type="checkbox" checked={captureMemory} onChange={(e) => { setCaptureMemory(e.target.checked); setSavedNotice('') }} />
          <span>{t('agentsCaptureMemory')}</span>
        </label>
      </div>

      <label className="agent-soul-editor">
        <span>{t('agentsSoulInstructionsLabel')}</span>
        <textarea
          rows={6}
          maxLength={8000}
          value={instructions}
          placeholder={t('agentsInstructionsHint')}
          onChange={(e) => { setInstructions(e.target.value); setSavedNotice('') }}
        />
        <small>{instructions.length} / 8000</small>
      </label>

      {savedNotice ? <p role="status" className="rooms-run-note">{savedNotice}</p> : null}
      {error ? <p role="alert" className="rooms-run-error">{error}</p> : null}

      <div className="agent-soul-footer">
        <button type="button" className="rooms-run-primary" disabled={busy} onClick={() => void save()}>
          {t(busy ? 'roomsLoading' : 'agentsSave')}
        </button>
      </div>
    </section>
  )
}
