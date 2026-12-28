import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentIdentity, RoomAvatarReference, WorkbenchDefaultCodeRoute, WorkbenchExecution } from '@shared/rooms-api'
import { RoomAvatarPicker } from './RoomAvatarPicker'
import { AgentPicker } from './AgentPicker'
import { WorkbenchTaskAgentPicker } from './WorkbenchTaskAgent'
import { agentMember, agentPath, useAgentResource } from './agent-client'
import { roomRequestId, roomsRequest, type RoomPresetCatalog } from './rooms-client'
import './agents.css'

const DEFAULT_WORKBENCH: NonNullable<AgentIdentity['workbench']> = { code: 'confirm', work: 'read', maxActiveTasks: 3 }
const CODE_LEVELS = ['off', 'confirm', 'auto'] as const
const EXTERNAL_WORK_LEVELS = ['off', 'read'] as const
const WORK_LEVELS = ['off', 'read', 'confirm', 'auto'] as const
const lines = (text: string) => [...new Set(text.split(/[,\n]/).map((item) => item.trim()).filter(Boolean))]
const pickDefaultCodeRoute = (model?: WorkbenchExecution['model']): WorkbenchDefaultCodeRoute | undefined => {
  if (!model?.model?.trim()) return undefined
  return {
    harnessId: model.harnessId ?? 'kun',
    model: model.model.trim(),
    ...(model.credentialMode ? { credentialMode: model.credentialMode } : {}),
    ...(model.providerId ? { providerId: model.providerId } : {}),
    ...(model.accountId ? { accountId: model.accountId } : {})
  }
}
export function AgentProfileForm({ agent: initialAgent, draft, active = true, onSaved }: { agent: AgentIdentity | null; draft?: { name?: string; title?: string; instructions?: string }; active?: boolean; onSaved: (agent: AgentIdentity) => void }) {
  const { t } = useTranslation('common')
  const uid = useId()
  const instructionsInputId = `${uid}-instructions`
  const instructionsHintId = `${uid}-instructions-hint`
  const instructionsCountId = `${uid}-instructions-count`
  const [agent, setAgent] = useState(initialAgent)
  const catalog = useAgentResource<RoomPresetCatalog>('/v1/rooms/presets', active)
  const templates = useAgentResource<{ templates: Array<Pick<AgentIdentity, 'name' | 'title' | 'instructions' | 'defaultRole' | 'presetId' | 'avatar' | 'templateId' | 'templateVersion'>> }>('/v1/agents/templates', active)
  const [templateRef, setTemplateRef] = useState({ templateId: agent?.templateId, templateVersion: agent?.templateVersion })
  const [name, setName] = useState(agent?.name ?? draft?.name ?? ''), [title, setTitle] = useState(agent?.title ?? draft?.title ?? '')
  const [instructions, setInstructions] = useState(agent?.instructions ?? draft?.instructions ?? '')
  const [role, setRole] = useState(agent?.defaultRole ?? 'developer'), [presetId, setPreset] = useState(agent?.presetId ?? 'general')
  const [avatar, setAvatar] = useState(agent?.avatar)
  const [roots, setRoots] = useState(agent?.allowedRepositoryRoots?.join('\n') ?? '')
  const [tools, setTools] = useState(agent?.capabilityOverrides?.blockedTools.join(', ') ?? '')
  const [allowedTools, setAllowedTools] = useState(agent?.capabilityOverrides?.allowedTools?.join(', ') ?? '')
  const [mcp, setMcp] = useState(agent?.capabilityOverrides?.blockedMcpServers.join(', ') ?? '')
  const [skills, setSkills] = useState(agent?.capabilityOverrides?.blockedSkills.join(', ') ?? '')
  const [skillsEnabled, setSkillsEnabled] = useState(agent?.capabilityOverrides?.skillsEnabled !== false)
  const [reviewerId, setReviewerId] = useState(agent?.reviewerAgentId), [reviewerName, setReviewerName] = useState('')
  const [memory, setMemory] = useState(agent?.memory ?? { readEnabled: true, captureEnabled: true })
  const [workbench, setWorkbench] = useState<NonNullable<AgentIdentity['workbench']>>(() => ({
    ...DEFAULT_WORKBENCH, ...agent?.workbench, ...(agent?.executor ? { work: agent.workbench?.work === 'read' ? 'read' : 'off' } : {})
  }))
  const [customDefaultRoute, setCustomDefaultRoute] = useState(() => Boolean(agent?.workbench?.defaultCodeRoute))
  const [advancedDirty, setAdvancedDirty] = useState(false)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const pending = useRef<{ hash: string; id: string } | null>(null)
  const initialAdvanced = useRef(JSON.stringify({
    templateId: agent?.templateId,
    templateVersion: agent?.templateVersion,
    role: agent?.defaultRole ?? 'developer',
    presetId: agent?.presetId ?? 'general',
    roots: agent?.allowedRepositoryRoots?.join('\n') ?? '',
    tools: agent?.capabilityOverrides?.blockedTools.join(', ') ?? '',
    allowedTools: agent?.capabilityOverrides?.allowedTools?.join(', ') ?? '',
    mcp: agent?.capabilityOverrides?.blockedMcpServers.join(', ') ?? '',
    skills: agent?.capabilityOverrides?.blockedSkills.join(', ') ?? '',
    skillsEnabled: agent?.capabilityOverrides?.skillsEnabled !== false,
    reviewerId: agent?.reviewerAgentId,
    memory: agent?.memory ?? { readEnabled: true, captureEnabled: true },
    workbench: {
      code: agent?.workbench?.code ?? DEFAULT_WORKBENCH.code,
      work: agent?.executor ? (agent.workbench?.work === 'read' ? 'read' : 'off') : (agent?.workbench?.work ?? DEFAULT_WORKBENCH.work),
      maxActiveTasks: agent?.workbench?.maxActiveTasks ?? DEFAULT_WORKBENCH.maxActiveTasks,
      ...(agent?.executor ? {} : agent?.workbench?.defaultCodeRoute ? { defaultCodeRoute: agent.workbench.defaultCodeRoute } : {})
    }
  }))
  const preview = agentMember({ ...(agent ?? {}), id: agent?.id ?? 'new-agent', name, avatar, defaultRole: role, presetId } as AgentIdentity)
  // An existing Agent's new look is saved the moment the studio confirms it; every conversation icon follows at once.
  const applyAvatar = async (next: RoomAvatarReference | undefined) => {
    setAvatar(next)
    if (!agent || busy) return
    setBusy(true); setError('')
    try {
      const result = await roomsRequest<{ agent: AgentIdentity }>(agentPath(agent.id), 'PATCH',
        { avatar: next ?? null, expectedRevision: agent.revision, clientRequestId: roomRequestId() })
      setAgent(result.agent)
    } catch (cause) { setError(String(cause)) } finally { setBusy(false) }
  }
  const save = async () => {
    if (busy) return
    if (!agent?.executor && workbench.code !== 'off' && customDefaultRoute && !workbench.defaultCodeRoute?.model) {
      setError(t('roomsWorkbenchDefaultCodeRouteRequired'))
      return
    }
    const savedWorkbench = {
      code: workbench.code,
      work: workbench.work,
      maxActiveTasks: workbench.maxActiveTasks,
      ...(!agent?.executor && workbench.code !== 'off' && customDefaultRoute && workbench.defaultCodeRoute ? { defaultCodeRoute: workbench.defaultCodeRoute } : {})
    }
    const currentAdvanced = JSON.stringify({
      templateId: templateRef.templateId, templateVersion: templateRef.templateVersion,
      role, presetId, roots, tools, allowedTools, mcp, skills, skillsEnabled, reviewerId, memory,
      workbench: savedWorkbench
    })
    const advancedChanged = advancedDirty || currentAdvanced !== initialAdvanced.current
    const advanced = { ...templateRef, defaultRole: role, presetId,
      allowedRepositoryRoots: lines(roots).length ? lines(roots) : null, reviewerAgentId: reviewerId ?? null, memory, workbench: savedWorkbench,
      capabilityOverrides: { blockedTools: lines(tools), allowedTools: lines(allowedTools).length ? lines(allowedTools) : agent?.capabilityOverrides?.allowedTools?.length === 0 ? [] : undefined,
        blockedMcpServers: lines(mcp), blockedSkills: lines(skills), skillsEnabled } }
    const fields = { name, title, instructions, avatar: avatar ?? null, ...(!agent || advancedChanged ? advanced : {}) }
    const payload = agent ? { ...fields, expectedRevision: agent.revision } :
      Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null))
    const hash = JSON.stringify(payload)
    if (pending.current?.hash !== hash) pending.current = { hash, id: roomRequestId() }
    setBusy(true); setError('')
    try {
      const result = await roomsRequest<{ agent: AgentIdentity }>(agent ? agentPath(agent.id) : '/v1/agents',
        agent ? 'PATCH' : 'POST', { ...payload, clientRequestId: pending.current.id })
      pending.current = null; setAgent(result.agent); onSaved(result.agent)
    } catch (cause) { setError(String(cause)) } finally { setBusy(false) }
  }
  return <form className="agent-profile-form" onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); void save() }}>
    <div className="agent-profile-body">
      {!agent ? <section className="agent-profile-section">
        <label className="agent-profile-field">{t('agentsTemplate')}<select defaultValue="" aria-label={t('agentsTemplate')} onChange={(event) => {
          const template = templates.data?.templates.find((value) => value.templateId === event.target.value)
          if (!template) { setTemplateRef({ templateId: undefined, templateVersion: undefined }); return }
          setTemplateRef({ templateId: template.templateId, templateVersion: template.templateVersion })
          if (!name) setName(template.name)
          setTitle(template.title); setInstructions(template.instructions); setRole(template.defaultRole); setPreset(template.presetId); setAvatar(template.avatar)
        }}><option value="">{t('agentsCustomTemplate')}</option>{templates.data?.templates.map((template) =>
          <option key={template.templateId} value={template.templateId}>{template.name}</option>)}</select></label>
      </section> : null}
      <section className="agent-profile-section agent-profile-identity">
        <RoomAvatarPicker id={preview.id} label={preview.displayName} avatar={avatar} onChange={(next) => void applyAvatar(next)} />
        <label className="agent-profile-field">{t('agentsName')}<input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="agent-profile-field">{t('agentsTitle')}<input maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      </section>
      <section className="agent-profile-section">
        <label className="agent-profile-field">
          <span className="agent-profile-label">{t('agentsInstructions')}</span>
          <textarea id={instructionsInputId} rows={7} maxLength={8000} value={instructions} onChange={(e) => setInstructions(e.target.value)} aria-describedby={`${instructionsHintId} ${instructionsCountId}`} />
          <span id={instructionsHintId} className="agent-profile-hint">{t('agentsInstructionsHint')}</span>
          <span id={instructionsCountId} className="agent-profile-count">{instructions.length} / 8000</span>
        </label>
      </section>
      <details className="agent-profile-advanced" onChange={() => setAdvancedDirty(true)}><summary>{t('directAdvanced')}</summary>
        <div className="agent-profile-advanced-body">
          <label className="agent-profile-field">{t('roomsRole')}<select value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
            {(['coordinator', 'developer', 'reviewer', 'diagnostician'] as const).map((value) =>
              <option key={value} value={value}>{t('rooms' + value[0].toUpperCase() + value.slice(1))}</option>)}
          </select></label>
          <label className="agent-profile-field">{t('roomsProfile')}<select value={presetId} onChange={(e) => setPreset(e.target.value)}>
            {!catalog.data?.presets.some((preset) => preset.id === presetId) ? <option value={presetId}>{presetId}</option> : null}
            {catalog.data?.presets.map((preset) => <option key={preset.id} value={preset.id} disabled={preset.available === false}>{preset.name}</option>)}
          </select></label>
          <label className="agent-checkbox"><input type="checkbox" checked={memory.readEnabled} onChange={(e) => setMemory({ ...memory, readEnabled: e.target.checked })} />{t('agentsReadMemory')}</label>
          <label className="agent-checkbox"><input type="checkbox" checked={memory.captureEnabled} onChange={(e) => setMemory({ ...memory, captureEnabled: e.target.checked })} />{t('agentsCaptureMemory')}</label>
          {!agent?.executor ? <label className="agent-checkbox">
            <input type="checkbox" checked={memory.idleReviewEnabled === true}
              disabled={!memory.readEnabled || !memory.captureEnabled}
              onChange={(e) => setMemory({ ...memory, idleReviewEnabled: e.target.checked })} />
            {t('agentsIdleMemoryReview')}
          </label> : null}
          <div className="agent-profile-field">
            <AgentPicker label={t('agentsChooseReviewer')} excluded={agent ? [agent.id] : []} onSelect={(value) => { setAdvancedDirty(true); setReviewerId(value.id); setReviewerName(value.name) }} />
            {reviewerId ? <div className="agent-profile-reviewer"><span>{reviewerName || t('agentsReviewerConfigured')}</span> <button type="button" onClick={() => { setAdvancedDirty(true); setReviewerId(undefined); setReviewerName('') }}>{t('roomsCancel')}</button></div> : null}
          </div>
          <div className="agent-profile-workbench" role="group" aria-label={t('roomsWorkbenchPolicyTitle')}>
            <strong className="agent-profile-label">{t('roomsWorkbenchPolicyTitle')}</strong>
            <label className="agent-profile-field">{t('roomsWorkbenchPolicyCode')}<select value={workbench.code} onChange={(e) => {
              const nextCode = e.target.value as typeof workbench.code
              if (nextCode === 'off') {
                setCustomDefaultRoute(false)
                setWorkbench({ ...workbench, code: nextCode, defaultCodeRoute: undefined })
              } else {
                setWorkbench({ ...workbench, code: nextCode })
              }
            }}>
              {CODE_LEVELS.map((level) => <option key={level} value={level}>{t('roomsWorkbenchPolicy_' + level)}</option>)}</select></label>
            <label className="agent-profile-field">{t('roomsWorkbenchPolicyWork')}<select value={workbench.work} aria-describedby={agent?.executor ? uid + '-external-work' : undefined} onChange={(e) => setWorkbench({ ...workbench, work: e.target.value as typeof workbench.work })}>
              {(agent?.executor ? EXTERNAL_WORK_LEVELS : WORK_LEVELS).map((level) => <option key={level} value={level}>{t('roomsWorkbenchPolicy_' + level)}</option>)}</select></label>
            {agent?.executor ? <span id={uid + '-external-work'} className="agent-profile-hint">{t('roomsWorkbenchExternalWorkHint')}</span> : null}
            <label className="agent-profile-field">{t('roomsWorkbenchPolicyMax')}<input type="number" min={1} max={5} value={workbench.maxActiveTasks}
              onChange={(e) => setWorkbench({ ...workbench, maxActiveTasks: Math.min(5, Math.max(1, Math.round(Number(e.target.value)) || 1)) })} /></label>
            {!agent?.executor && workbench.code !== 'off' ? <div className="agent-profile-field">
              <div className="flex items-center justify-between gap-2">
                <span>{t('roomsWorkbenchDefaultCodeRoute')}</span>
                <button type="button" className="rooms-run-secondary text-xs" onClick={() => {
                  setAdvancedDirty(true)
                  if (customDefaultRoute) {
                    setCustomDefaultRoute(false)
                    setWorkbench({ ...workbench, defaultCodeRoute: undefined })
                  } else {
                    setCustomDefaultRoute(true)
                  }
                }}>{t(customDefaultRoute ? 'roomsWorkbenchDefaultCodeRouteClear' : 'roomsWorkbenchDefaultCodeRouteChoose')}</button>
              </div>
              {customDefaultRoute ? <div className="agent-profile-default-route">
                <WorkbenchTaskAgentPicker code execution={{ mode: 'direct', ...(workbench.defaultCodeRoute ? { model: workbench.defaultCodeRoute } : {}) }}
                  onChange={(next) => { setAdvancedDirty(true); setError(''); setWorkbench({ ...workbench, defaultCodeRoute: pickDefaultCodeRoute(next.model) }) }} />
              </div> : <span className="agent-profile-hint">{t('roomsWorkbenchDefaultCodeRouteAuto')}</span>}
            </div> : null}
            <span className="agent-profile-hint">{t('roomsWorkbenchPolicyHint')}</span>
            <span className="agent-profile-hint">{t('roomsWorkbenchDispatchPolicyHint')}</span>
          </div>
          <details className="agent-profile-limits"><summary>{t('agentsLimits')}</summary>
            <div className="agent-profile-limits-body">
              <label className="agent-profile-field">{t('agentsRepositoryCeiling')}<textarea value={roots} onChange={(e) => setRoots(e.target.value)} rows={3} /></label>
              <label className="agent-profile-field">{t('agentsAllowedTools')}<input value={allowedTools} onChange={(e) => setAllowedTools(e.target.value)} /></label>
              <label className="agent-profile-field">{t('agentsBlockedTools')}<input value={tools} onChange={(e) => setTools(e.target.value)} /></label>
              <label className="agent-profile-field">{t('agentsBlockedMcp')}<input value={mcp} onChange={(e) => setMcp(e.target.value)} /></label>
              <label className="agent-profile-field">{t('agentsBlockedSkills')}<input value={skills} onChange={(e) => setSkills(e.target.value)} /></label>
              <label className="agent-checkbox"><input type="checkbox" checked={skillsEnabled} onChange={(e) => setSkillsEnabled(e.target.checked)} />{t('agentsEnableSkills')}</label>
            </div>
          </details>
        </div>
      </details>
    </div>
    <div className="agent-profile-savebar">
      {error ? <p role="alert" className="rooms-run-error agent-profile-error">{error}</p> : null}
      <button type="submit" className="rooms-run-primary" disabled={busy}>{t(busy ? 'roomsLoading' : 'agentsSave')}</button>
    </div>
  </form>
}
