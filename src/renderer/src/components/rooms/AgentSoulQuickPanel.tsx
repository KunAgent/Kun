import { useEffect, useState, type ReactElement } from 'react'
import { Check, Plus, ArrowUpRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentIdentity } from '@shared/rooms-api'
import { agentPath, useAgentResource } from './agent-client'
import { roomRequestId, roomsRequest } from './rooms-client'

const STYLE_CHIP_KEYS = [
  'conclusionFirst', 'conciseDirect', 'proactiveRisks', 'alignBeforeCode'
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

  const dirty = instructions !== (agent.instructions ?? '') || codePolicy !== (agent.workbench?.code ?? 'confirm') ||
    readMemory !== (agent.memory.readEnabled !== false) || captureMemory !== (agent.memory.captureEnabled !== false)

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
        memory: { ...agent.memory, readEnabled: readMemory, captureEnabled: captureMemory }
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
        <h2 className="memory-panel-title">{t('memoryTab_soul')}</h2>
        <p>{t('memoryStyleHint')}</p>
        <div className="agent-soul-chips">
          {STYLE_CHIP_KEYS.map((key) => {
            const label = t(`agentsSoulChip_${key}`)
            const selected = hasInstructionLine(instructions, label)
            return (
              <button
                key={key}
                type="button"
                className={`agent-soul-chip${selected ? ' is-selected' : ''}`}
                aria-pressed={selected}
                title={label}
                disabled={busy || (!selected && toggleInstructionLine(instructions, label).length > 8000)}
                onClick={() => {
                  setInstructions((current) => toggleInstructionLine(current, label))
                  setSavedNotice('')
                }}
              >
                {selected ? <Check size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
                <span>{t(`memoryStyle_${key}`)}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="agent-soul-editor">
        <div className="agent-soul-head">
          <h3>{t('memoryStyleEditor')}</h3>
          {onOpenMarkdown ? <button type="button" onClick={onOpenMarkdown} disabled={busy}>
            SOUL.md <ArrowUpRight size={13} aria-hidden="true" />
          </button> : null}
        </div>
        <textarea rows={3} maxLength={8000} value={instructions} disabled={busy}
          aria-label={t('agentsSoulInstructionsLabel')} placeholder={t('agentsInstructionsHint')}
          onChange={(e) => { setInstructions(e.target.value); setSavedNotice('') }} />
        <small>{instructions.length} / 8000</small>
      </div>

      <div className="agent-soul-section agent-soul-policy">
        <h3>{t('roomsWorkbenchPolicyCode')}</h3>
        <div className="agent-soul-policy-row" role="group" aria-label={t('roomsWorkbenchPolicyCode')}>
          {(['confirm', 'auto', 'off'] as const).map((level) => (
            <button
              key={level}
              type="button"
              className={`agent-soul-policy-pill${codePolicy === level ? ' is-selected' : ''}`}
              aria-pressed={codePolicy === level} disabled={busy}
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
          <input type="checkbox" className="memory-switch" role="switch" disabled={busy} checked={readMemory} onChange={(e) => { setReadMemory(e.target.checked); setSavedNotice('') }} />
          <span>{t('agentsReadMemory')}</span>
        </label>
        <label className="agent-checkbox">
          <input type="checkbox" className="memory-switch" role="switch" disabled={busy} checked={captureMemory} onChange={(e) => { setCaptureMemory(e.target.checked); setSavedNotice('') }} />
          <span>{t('agentsCaptureMemory')}</span>
        </label>
      </div>

      {error ? <div role="alert" className="memory-panel-notice">{t('memoryPanelError')}
        <details><summary>{t('memoryPanelDetails')}</summary><code>{error}</code></details>
      </div> : null}
      <div className="agent-soul-footer">
        <small role="status">{savedNotice || (dirty ? t('memoryStyleUnsaved') : '')}</small>
        <button type="button" className="rooms-run-primary" disabled={busy || !dirty || Boolean(savedNotice)} onClick={() => void save()}>
          {t(busy ? 'roomsLoading' : 'agentsSave')}
        </button>
      </div>
    </section>
  )
}
