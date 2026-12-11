import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { KubaiSliders as Settings2 } from '../icons/kubai-main-icons'
import { useChatStore } from '../../store/chat-store'
import { useClaudeAccounts } from '../../hooks/use-claude-accounts'
import { namedClaudeAccountId } from '../../../../../kun/src/contracts/harness-accounts'
import type { AgentIdentity } from '@shared/rooms-api'
import { CodingAgentRouteSelect } from './CodingAgentRouteSelect'
import { CODING_ROUTE_SOURCE_LABELS } from './coding-agent-route-select-logic'
import { RoomAvatar } from './RoomAvatar'
import { codingRouteKey, useCodingAgentCatalog, type CodingAgentEntry, type CodingAgentRoute } from './coding-agent-client'
import './room-new-chat-coding.css'

/** Codex, Claude Code and OpenCode as chat contacts; each row pins one engine route. */
export function RoomNewChatCodingAgents({ busy, group, selected, onChoose, onClose }: {
  busy: boolean
  group: boolean
  selected: AgentIdentity[]
  onChoose: (entry: CodingAgentEntry, route: CodingAgentRoute) => void
  onClose?: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const catalog = useCodingAgentCatalog(true)
  const [choices, setChoices] = useState<Record<string, string>>({})
  const agents = catalog.data?.agents ?? []
  const accounts = useClaudeAccounts(agents.some((agent) => agent.models.some((route) =>
    namedClaudeAccountId(agent.harnessId, route.credentialMode, route.providerId))))
  return <section className="direct-coding-agents" aria-labelledby="direct-coding-agents-title">
    <header>
      <div className="flex items-center justify-between gap-2">
        <h3 id="direct-coding-agents-title">{t('directCodingAgents')}</h3>
        <button type="button" className="inline-flex items-center gap-1 text-[11px] text-ds-muted hover:text-ds-ink"
          onClick={() => { onClose?.(); useChatStore.getState().openSettings('agentsHarnesses') }}>
          <Settings2 size={12} aria-hidden="true" />
          <span>{t('directCodingAgentsManage')}</span>
        </button>
      </div>
      <p>{t(group ? 'directCodingAgentsGroupHint' : 'directCodingAgentsHint')}</p>
    </header>
    {!catalog.data && !catalog.error ? <p className="direct-new-chat-empty" role="status">{t('directCodingAgentsLoading')}</p> : null}
    {catalog.data && !agents.length ? <p className="direct-new-chat-empty" role="status">{t('directCodingAgentsEmpty')}</p> : null}
    {agents.map((entry) => {
      const key = choices[entry.harnessId] ?? (entry.models[0] ? codingRouteKey(entry.models[0]) : '')
      const route = entry.models.find((item) => codingRouteKey(item) === key) ?? entry.models[0]
      const chosen = selected.some((agent) => agent.executor?.harnessId === entry.harnessId)
      const ready = entry.available && Boolean(route)
      const accountName = (choice: CodingAgentRoute): string | undefined => {
        const id = namedClaudeAccountId(entry.harnessId, choice.credentialMode, choice.providerId)
        return id ? accounts?.find((account) => account.id === id)?.name ?? id : undefined
      }
      const source = route?.credentialMode ? accountName(route) ?? t(CODING_ROUTE_SOURCE_LABELS[route.credentialMode]) : undefined
      return <div key={entry.harnessId} className="direct-coding-agent" data-ready={ready || undefined}>
        <button type="button" disabled={busy || !ready} aria-pressed={group ? chosen : undefined}
          onClick={() => { if (route) onChoose(entry, route) }}>
          <RoomAvatar avatar={{ kind: 'harness', harnessId: entry.harnessId }} id={entry.harnessId} label={entry.displayName} size={38} />
          <span><strong>{entry.displayName}</strong>
            <small>{ready ? source ?? route!.model : entry.detecting ? t('directCodingAgentDetecting')
              : entry.reason ?? t('directCodingAgentUnavailable')}</small></span>
        </button>
        {ready ? <CodingAgentRouteSelect label={t('directCodingAgentModel', { name: entry.displayName })} routes={entry.models} accountName={accountName}
          value={route!} disabled={busy} onChange={(next) => setChoices({ ...choices, [entry.harnessId]: next })} /> : null}
      </div>
    })}
    {catalog.error ? <p className="direct-coding-agents-error" role="alert">{catalog.error}</p> : null}
  </section>
}
